// Offline integration fixture. Real Pi child processes, real routed tools; scripted completions.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPiJiti, piPackageRoot } from '../test-helpers.mjs';
import { runSubagent } from '../agent/extensions/subagent/runtime.js';

const pi = process.argv[2];
assert.ok(pi && path.isAbsolute(pi), 'pass the absolute path to the installed Pi executable');
const root = fileURLToPath(new URL('../../', import.meta.url));
const home = mkdtempSync(path.join(os.tmpdir(), 'pi-sdd-roles-'));
const agent = path.join(home, 'candidate/agent');
const sandbox = path.join(home, 'candidate/sandbox');
const cwd = path.join(home, 'fixture');
const env = { HOME: home, TMPDIR: home, PATH: process.env.PATH, PI_OFFLINE: '1', PI_CODING_AGENT_DIR: agent };
const workerSecret = randomUUID();
let scenario, providerError, client, startup, stop;
const server = createServer(async (req, res) => {
  try {
    let data = ''; for await (const chunk of req) data += chunk;
    const body = JSON.parse(data), messages = body.messages;
    const names = body.tools.map(t => t.function.name).sort();
    assert.deepEqual(names, [...scenario.tools].sort());
    if (scenario.repair) assert.ok(JSON.stringify(messages).includes(workerSecret), 'worker lost its previous session');
    if (scenario.verifier) assert.ok(!JSON.stringify(messages).includes(workerSecret), 'verifier saw worker context');
    const result = messages.at(-1).role === 'tool';
    const call = { index: 0, id: `call_${randomUUID()}`, type: 'function', function: { name: scenario.tool, arguments: JSON.stringify(scenario.args) } };
    const delta = result ? { role: 'assistant', content: scenario.answer } : { role: 'assistant', tool_calls: [call] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [part, finish] of [[delta, null], [{}, result ? 'stop' : 'tool_calls']]) {
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: part, finish_reason: finish }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  } catch (e) { providerError = e; res.writeHead(400); res.end('fixture expectation failed'); }
});
try {
  mkdirSync(cwd); mkdirSync(path.join(agent, 'extensions'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd, env });
  cpSync(path.join(root, 'pi/sandbox'), sandbox, { recursive: true });
  cpSync(path.join(root, 'pi/agent/extensions/srt-tool-routing'), path.join(agent, 'extensions/srt-tool-routing'), { recursive: true });
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
  json(path.join(sandbox, 'config.json'), { version: 1, filesystem: { readOnly: [], readWrite: [] } });
  json(path.join(agent, 'settings.json'), { extensions: ['-builtin:mcp'], quietStartup: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  json(path.join(agent, 'models.json'), { providers: { fixture: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture', models: [{ id: 'test', name: 'Test', contextWindow: 32000, maxTokens: 4096 }] } } });
  // Sandbox startup derives policy from HOME in its controller subprocess.
  const { beginControllerStartup, acquireControllerLease, stopStartedController } = await import(path.join(sandbox, 'client.mjs'));
  stop = stopStartedController;
  const saved = process.env; process.env = { ...env };
  try { startup = beginControllerStartup({ launchDirectory: cwd }); } finally { process.env = saved; }
  const lease = await acquireControllerLease({ startup, clientId: 'isolated-roles' }); client = lease.client;
  Object.assign(env, { PI_SRT_ROUTING: '1', PI_SRT_ROUTING_SOCKET: startup.socketPath, PI_SRT_ROUTING_LEASE: lease.leaseToken,
    PI_SRT_ROUTING_WORKSPACE_KEY: startup.workspaceKey, PI_SRT_ROUTING_WORKSPACE_ROOT: startup.workspaceRoot,
    PI_SRT_ROUTING_POLICY_GENERATION: lease.status.policyGeneration, PI_SRT_ROUTING_IMAGE_GENERATION: lease.status.runtimeGeneration });
  const run = async (stage, turn, sessionId) => {
    scenario = turn; const results = [];
    const r = await runSubagent({ prompt: turn.prompt ?? stage, model: 'fixture/test', cwd, activeTools: turn.tools,
      systemPrompt: `Integration fixture: ${stage}`, signal: AbortSignal.timeout(30000),
      onEvent(e) { if (e.type === 'tool_execution_end') results.push(e); } }, { piCommand: pi, baseEnv: env, tmpRoot: home, workflowSessionId: sessionId });
    assert.equal(results.length, 1, JSON.stringify(results)); assert.ok(!results[0].isError, JSON.stringify(results[0]));
    assert.equal(results[0].toolName, turn.tool); assert.equal(r.output, turn.answer);
    return results[0].result;
  };
  writeFileSync(path.join(cwd, 'brief.txt'), 'Write only OK to result.txt.');
  const loader = await createPiJiti(import.meta.url, { 'typebox/value': path.join(piPackageRoot, 'node_modules/typebox/build/value/index.mjs') });
  const { runGraph } = await loader.import(path.join(root, 'pi/agent/extensions/pi-spec-driven-development/graph.ts'));
  const roles = []; let builderSession;
  const final = await runGraph('Write only OK to result.txt.', async (role, prompt, session) => {
    roles.push(role);
    if (role === 'planner') {
      const answer = 'Change result.txt only.';
      await run(role, { prompt, tools: ['read'], tool: 'read', args: { path: 'brief.txt' }, answer }, session);
      return { output: answer, evidence: [] };
    }
    if (role === 'worker') {
      const repair = !!builderSession;
      if (repair) assert.equal(session, builderSession); else builderSession = session;
      const answer = JSON.stringify({ summary: 'Built.', questions: [] });
      await run(role, { repair, tools: ['write'], tool: 'write', args: { path: 'result.txt', content: repair ? 'OK' : 'OK plus unrelated behavior' },
        prompt: repair ? prompt : `${prompt} Private marker ${workerSecret}`, answer }, session);
      return { output: answer, evidence: [] };
    }
    assert.equal(session, undefined);
    const excess = readFileSync(path.join(cwd, 'result.txt'), 'utf8') !== 'OK';
    const answer = JSON.stringify({ correctness: 'pass', minimality: excess ? 'fail' : 'pass', observations:[{criterion:'output',command:'cat result.txt',observed:excess?'excess':'OK'}], findings: excess ? ['Remove unrelated behavior'] : [], questions: [], summary: 'Checked.' });
    const observed = await run(role, { verifier: true, prompt, tools: ['bash'], tool: 'bash', args: { command: 'cat result.txt' }, answer });
    assert.match(JSON.stringify(observed), excess ? /unrelated behavior/ : /OK/);
    return { output: answer, evidence: [{command:"cat result.txt",output:JSON.stringify(observed),failed:false}] };
  });
  assert.equal(final.disposition, 'verified'); assert.deepEqual(roles, ['planner','worker','verifier','worker','verifier']);
  assert.equal(readFileSync(path.join(cwd, 'result.txt'), 'utf8'), 'OK');
  console.log('Real routed Pi children: plan, build, verify, reopen builder, fresh verification passed (scripted provider)');
} catch (e) { throw providerError ?? e; }
finally { server.close(); try { await client?.release(); } finally { if (startup) stop(startup); rmSync(home, { recursive: true, force: true }); } }
