"""Smoke-test skill discovery in an offline, credential-free Pi RPC instance."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


root = Path(__file__).resolve().parents[2]
skill = root / 'agents/skills/spec-driven-development'
# Discovery only: never prompt a model or borrow the production launcher/profile.
pi = Path(sys.argv[1]).resolve(strict=True)
with tempfile.TemporaryDirectory(prefix='pi-sdd-') as directory:
    home = Path(directory).resolve()
    profile = home / '.pi/agent'
    profile.mkdir(parents=True)
    workspace = home / 'fixture'
    workspace.mkdir()
    env = {'HOME': str(home), 'PATH': os.environ['PATH'], 'PI_OFFLINE': '1',
           'PI_CODING_AGENT_DIR': str(profile), 'TMPDIR': str(home), 'PI_SRT_ROUTING': '1',
           'PI_SDD_TEST_PROFILE': '1'}
    # Use the candidate settings as the base; no package installs or auth in this probe.
    settings = json.loads((root / 'pi/agent/settings.json').read_text())
    settings.update(packages=[], extensions=[], skills=[str(skill)])
    (profile / 'settings.json').write_text(json.dumps(settings))
    routing = root / 'pi/agent/extensions/srt-tool-routing/index.ts'
    candidate = root / 'pi/agent/extensions/pi-spec-driven-development/index.ts'
    result = subprocess.run([pi, '--mode', 'rpc', '--no-session', '--no-builtin-tools',
                             '--no-extensions', '-e', routing, '-e', candidate, '--no-mcp', '--no-context-files'],
                            cwd=workspace, env=env, text=True, timeout=25, check=True,
                            input='{"type":"get_commands"}\n', capture_output=True)
    response = next(json.loads(line) for line in result.stdout.splitlines()
                    if '"get_commands"' in line)
    commands = response['data']['commands']
    assert any(cmd['name'] == 'sandbox' for cmd in commands), commands
    assert any(cmd['name'] == 'drive-with-spec' for cmd in commands), commands
    skills = [cmd for cmd in commands if cmd['source'] == 'skill']
    assert [cmd['name'] for cmd in skills] == ['skill:spec-driven-development'], skills
    assert Path(skills[0]['sourceInfo']['path']).resolve() == skill / 'SKILL.md', skills
    print(f'Isolated Pi loaded {skills[0]["sourceInfo"]["path"]}')
