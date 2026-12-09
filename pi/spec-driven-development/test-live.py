"""Opt-in live smoke test. Only harness token gets the real HOME; no tokens are copied."""
import json
import os
from pathlib import Path
import queue
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time


root = Path(__file__).resolve().parents[2]
pi = Path(sys.argv[1]).resolve(strict=True)
harness = shutil.which('harness')
assert harness, 'harness command required'
roles = json.loads((root / 'pi/agent/settings.json').read_text())['workflowModels']
source = json.loads((Path.home() / '.pi/agent/models.json').read_text())['providers']['litellm']
ids = {model.split('/', 1)[1] for model in roles.values()}
models = [m for m in source['models'] if m['id'] in ids]
assert {m['id'] for m in models} == ids
provider = {k: source[k] for k in ('baseUrl', 'api')}
provider.update(models=models, apiKey='!' + shlex.join(['env', f'HOME={Path.home()}', harness, 'token']))
flags = set(sys.argv[2:]); assert flags <= {'--inject-defect', '--restart', '--automatic', '--routine', '--refine', '--linked', '--unrouted', '--large'}, flags
automatic = '--automatic' in flags
routine = '--routine' in flags
refine = '--refine' in flags
assert not routine or flags == {'--routine'}
assert not refine or flags == {'--refine'}
inject = '--inject-defect' in flags
restart = '--restart' in flags
routed = '--unrouted' not in flags
spec = 'Running node greet.js Ada should print Hello, Ada! on one line. With no argument it must still print Hello! on one line. No new CLI options, dependencies or other changes.'
if refine:
    spec += ' For the empty string and whitespace-only names, product policy is not decided: proceed provisionally and return both questions at the end, not while building.'
clarification = 'For an empty or whitespace-only name, print Hello! as if no argument was provided.'
with tempfile.TemporaryDirectory(prefix='pi-sdd-live-') as tmp:
    home = Path(tmp).resolve()
    profile = home / 'candidate/agent'
    sandbox = profile.parent / 'sandbox'
    cwd = home / 'fixture'
    cwd.mkdir()
    env = {'PATH': f'{pi.parent}:{os.environ["PATH"]}', 'HOME': str(home), 'TMPDIR': str(home),
           'PI_CODING_AGENT_DIR': str(profile), 'PI_SRT_ROUTING': '1', 'PI_OFFLINE': '1',
           'PI_SRT_ROUTING_HANDSHAKE_FILE': str(home / 'ready')}
    if not routed:
        for key in ('PI_SRT_ROUTING', 'PI_SRT_ROUTING_HANDSHAKE_FILE'): del env[key]
    shutil.copytree(root / 'pi/sandbox', sandbox, symlinks=True)
    (sandbox / 'config.json').write_text('{"version":1,"filesystem":{"readOnly":[],"readWrite":[]}}')
    shutil.copytree(root / 'agents/skills/spec-driven-development', cwd / '.agents/skills/spec-driven-development')
    for ext in ['srt-tool-routing', 'pi-spec-driven-development']:
        shutil.copytree(root / 'pi/agent/extensions' / ext, profile / 'extensions' / ext, symlinks=True)
    if restart:
        # Test-only failpoint in the copied graph: kill the actual parent after
        # the worker's graph step is checkpointed but before verifier dispatch.
        graph = profile / 'extensions/pi-spec-driven-development/graph.ts'
        hook = "onEvent: e => { if (e.type === 'graph_start')"
        text = graph.read_text(); assert text.count(hook) == 1
        graph.write_text("import {existsSync,writeFileSync} from 'node:fs';\n" + text.replace(hook,
            "onEvent: e => { if(e.type === 'step_start' && e.scheduled?.includes('verifier') && !existsSync(process.env.HOME+'/killed')) { writeFileSync(process.env.HOME+'/killed','1'); process.kill(process.pid,'SIGKILL'); } if (e.type === 'graph_start')"))
    if inject:
        # Fault injection is confined to this temporary test profile. After the
        # first writer exits, put back the broken CLI. The verifier is not told.
        (profile / 'extensions/fault.ts').write_text("""
          import { existsSync, writeFileSync } from 'node:fs';
          import path from 'node:path';
          export default function(pi) {
            if (process.env.PI_SUBAGENT_CHILD !== '1' || !process.env.PI_SRT_ROUTING_BUILTIN_TOOLS?.split(',').includes('write')) return;
            pi.on('session_shutdown', (_event, ctx) => {
              const marker = path.join(process.env.HOME, 'fault-injected');
              if (existsSync(marker)) return;
              writeFileSync(marker, 'once', { flag: 'wx' });
              writeFileSync(path.join(ctx.cwd, 'greet.js'), 'console.log("Hello!");\\n');
            });
          }
        """)
    runtime = profile / 'extensions/subagent/runtime.js'
    runtime.parent.mkdir(); shutil.copyfile(root / 'pi/agent/extensions/subagent/runtime.js', runtime)
    (profile / 'models.json').write_text(json.dumps({'providers': {'litellm': provider}}))
    (profile / 'settings.json').write_text(json.dumps({'extensions': ['-builtin:mcp'], 'quietStartup': True, 'workflowModels': roles,
                                                       'skills': [str(cwd / '.agents/skills/spec-driven-development')]}))
    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@invalid', '-c', 'commit.gpgSign=false', *args], cwd=cwd, env=env)
    git('init', '-q'); (cwd / 'greet.js').write_text('console.log("Hello!");\n'); git('add', 'greet.js', '.agents'); git('commit', '-qm', 'baseline')
    if '--linked' in flags:
        linked = home / 'linked-fixture'
        git('worktree', 'add', '--quiet', '--detach', str(linked), 'HEAD')
        cwd = linked
    if '--large' in flags:
        # A checkout whose per-path inventory alone exceeds the graph state limit.
        (cwd / 'bulk').mkdir()
        for i in range(30500): (cwd / f'bulk/untracked-user-file-with-a-long-name-{i}.txt').write_text('')
    (cwd / 'user-notes.txt').write_text('staged\n'); git('add', 'user-notes.txt')
    (cwd / 'user-notes.txt').write_text('unstaged\n'); (cwd / 'untracked.txt').write_text('mine\n')
    initial_status = git('status','--short')
    def launch():
        proc = subprocess.Popen(['/bin/sh', '-c', 'export PI_SRT_ROUTING_COLD_ROOT_PID=$$; exec "$@"', 'pi-test', pi,
                                 '--mode', 'rpc', '--session-id', 'qualification-parent', *(['--no-builtin-tools'] if routed else []), '--model', roles['planner']],
                                cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True)
        events = queue.Queue()
        def read_output():
            for line in proc.stdout:
                events.put(json.loads(line))
            events.put(None)
        threading.Thread(target=read_output, daemon=True).start()
        return proc, events
    proc, events = launch()
    def send(**msg):
        proc.stdin.write(json.dumps(msg) + '\n'); proc.stdin.flush()
    try:
        deadline = time.monotonic() + 30
        while routed and not (home / 'ready').exists() and proc.poll() is None and time.monotonic() < deadline:
            time.sleep(.1)
        assert not routed or json.loads((home / 'ready').read_text())['ok'], 'SRT not ready'
        send(type='get_commands', id='discovery')
        edits = 0; skill_loaded = False; recovered = False; confirmed = 0; phases = []; deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            e = events.get(timeout=max(1, deadline-time.monotonic()))
            if e is None and restart and not recovered and (home / 'killed').exists():
                assert proc.wait(timeout=5) == -signal.SIGKILL
                proc.stdin.close(); proc.stdout.close()
                time.sleep(32)  # native graph checkpoint lease TTL; never break a live lease
                (home / 'ready').unlink(missing_ok=True)
                proc, events = launch(); recovered = True
                ready_deadline = time.monotonic() + 30
                while not (home / 'ready').exists() and time.monotonic() < ready_deadline: time.sleep(.1)
                assert json.loads((home / 'ready').read_text())['ok']
                send(type='get_commands', id='discovery'); continue
            assert e is not None, 'Pi exited before reporting'
            if e.get('type') == 'tool_execution_start' and e.get('toolName') == 'read' and 'spec-driven-development/SKILL.md' in str(e.get('args')): skill_loaded = True
            if e.get('type') == 'extension_error': raise RuntimeError(e.get('error', e.get('message')))
            if e.get('type') == 'response' and not e.get('success'):
                raise RuntimeError(e.get('error'))
            if e.get('id') == 'discovery':
                assert any(c['name'] == 'drive-with-spec' for c in e['data']['commands'])
                if recovered: send(type='prompt', id='drive', message='/drive-with-spec')
                elif routine: send(type='prompt', id='ordinary', message='Explain in one sentence what console.log does. Do not change files.')
                elif automatic: send(type='prompt', id='draft', message='We need a behavior change and I want to agree on the outcome and proof before you implement anything. Draft the spec for me to review: ' + spec)
                else: send(type='prompt', id='brainstorm', message='We are drafting a spec. No tools or edits. Acknowledge in one sentence: ' + spec)
            if routine and e.get('type') == 'agent_settled':
                assert not confirmed and not phases and not skill_loaded and git('status','--short') == initial_status
                print('Routine explanation finished with no workflow, prompts or edits.'); break
            if not automatic and not routine and e.get('type') == 'agent_end' and not confirmed and not phases:
                send(type='prompt', id='drive', message='/drive-with-spec ' + spec)
            if e.get('type') == 'extension_ui_request':
                if e['method'] == 'confirm':
                    if confirmed: assert refine and confirmed == 1 and edits == 1 and clarification in e['message']
                    else: assert e['message'] == spec or automatic and 'Ada' in e['message'] and 'Hello!' in e['message']
                    confirmed += 1; send(type='extension_ui_response', id=e['id'], confirmed=True)
                elif e['method'] == 'setStatus' and e.get('statusKey') == 'spec-driven-development' and e.get('statusText'):
                    phases.append(e['statusText']); print(phases[-1], flush=True)
                elif e['method'] == 'editor' and refine:
                    assert edits == 0 and confirmed == 1 and 'Refine' in e['title']
                    edits += 1; send(type='extension_ui_response', id=e['id'], value=clarification)
                elif e['method'] in ('select', 'input', 'editor'):
                    raise RuntimeError('Unexpected mid-run interaction: ' + e['method'])
                elif e['method'] == 'notify' and e.get('notifyType') == 'error':
                    raise RuntimeError(e.get('message'))
            if automatic and confirmed and e.get('method') == 'setStatus' and e.get('statusKey') == 'spec-driven-development' and not e.get('statusText'):
                send(type='get_entries', id='report')
            if e.get('id') == 'drive':
                assert e['data']['disposition'] == 'handled', e
                send(type='get_entries', id='report')
            if e.get('id') == 'report':
                reports = [m for m in e['data']['entries'] if m.get('customType') == 'spec-driven-development']
                assert len(reports) == 1 and reports[0]['content'].startswith('Spec run: verified'), (reports, [x.get('type') for x in e['data']['entries']])
                break
        else:
            raise TimeoutError('Workflow did not finish')
        if routine: sys.exit(0)
        assert confirmed == (2 if refine else 1) and phases[:2] == ['Spec: planner', 'Spec: worker'] and phases[-1] == 'Spec: verifier', phases
        assert not automatic or skill_loaded, 'parent never read the workflow skill'
        assert recovered == restart
        if inject:
            assert (home / 'fault-injected').exists()
            assert phases == ['Spec: planner', 'Spec: worker', 'Spec: verifier', 'Spec: worker', 'Spec: verifier'], phases
        examples = [([], 'Hello!\n'), (['Ada'], 'Hello, Ada!\n')]
        if refine:
            assert edits == 1; examples.extend([([''], 'Hello!\n'), (['   '], 'Hello!\n')])
        for args, expected in examples:
            assert subprocess.check_output(['node','greet.js',*args], cwd=cwd, env=env, text=True) == expected
        assert git('status', '--short') == b' M greet.js\n' + initial_status
        assert git('show', ':user-notes.txt') == b'staged\n'
        assert (cwd / 'user-notes.txt').read_text() == 'unstaged\n' and (cwd / 'untracked.txt').read_text() == 'mine\n'
        print(f'Verified live result; {confirmed} approvals, correct CLI behavior, no unrelated changes.')
    finally:
        proc.stdin.close()
        try: proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGTERM); proc.wait(timeout=5)
