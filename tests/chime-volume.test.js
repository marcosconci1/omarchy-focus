import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
for (const [name, args] of [['playChime', []], ['playChimeTimes', [3]]]) {
  test(`${name} limits volume for every supported audio player`, () => {
    const start = source.indexOf('    function ' + name + '(');
    assert.notEqual(start, -1);
    const body = source.slice(start, source.indexOf('\n    }', start) + 6);
    const commands = [];
    const context = vm.createContext({
      root: { chimeFilePath: '/plugin with spaces/assets/sounds/soft-focus-cue.wav' },
      runShellCommand: command => commands.push(command)
    });
    const helperStart = source.indexOf('    function chimePlaybackCommand(');
    if (helperStart !== -1) {
      vm.runInContext(source.slice(helperStart, source.indexOf('\n    }', helperStart) + 6), context);
    }
    vm.runInContext(body, context);
    context[name](...args);
    assert.equal(commands.length, 1);
    const command = commands[0];
    assert.match(command, /mpv --really-quiet --volume=20 /);
    assert.match(command, /paplay --volume=13107 /);
    assert.match(command, /pw-play --volume=0\.2 /);
    assert.doesNotMatch(command, /wpctl|pactl|amixer/);
    assert.ok(command.includes("'/plugin with spaces/assets/sounds/soft-focus-cue.wav'"), command);
    assert.doesNotMatch(command, /complete\.oga/);
  });
}

test('the approved musical cue is bundled with the plugin', () => {
  const audio = readFileSync(new URL('../assets/sounds/soft-focus-cue.wav', import.meta.url));
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(audio.toString('ascii', 8, 12), 'WAVE');
  assert.match(source, /Qt\.resolvedUrl\("assets\/sounds\/soft-focus-cue\.wav"\)/);
});
