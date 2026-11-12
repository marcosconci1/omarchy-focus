import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

const source = readFileSync(new URL('../Panel.qml', import.meta.url), 'utf8');
const cue = new URL('../assets/sounds/soft-focus-cue.wav', import.meta.url).pathname;

test('the approved Arcade clear completion fanfare is bundled as PCM WAV', () => {
  const audio = readFileSync(new URL('../assets/sounds/arcade-clear.wav', import.meta.url));
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(audio.toString('ascii', 8, 12), 'WAVE');
  assert.match(source, /Qt\.resolvedUrl\("assets\/sounds\/arcade-clear\.wav"\)/);
});

test('the approved Quiet breath expiry cue is bundled as 48 kHz stereo PCM', () => {
  const audio = readFileSync(new URL('../assets/sounds/quiet-breath.wav', import.meta.url));
  assert.equal(audio.toString('ascii',0,4),'RIFF');
  assert.equal(audio.toString('ascii',8,12),'WAVE');
  const chunks={};
  for(let offset=12;offset+8<=audio.length;) {
    const name=audio.toString('ascii',offset,offset+4),size=audio.readUInt32LE(offset+4);
    chunks[name]=audio.subarray(offset+8,offset+8+size);
    offset+=8+size+(size%2);
  }
  assert.equal(chunks['fmt '].readUInt16LE(0),1,'PCM encoding');
  assert.equal(chunks['fmt '].readUInt16LE(2),2,'stereo');
  assert.equal(chunks['fmt '].readUInt32LE(4),48000);
  assert.equal(chunks['fmt '].readUInt16LE(14),16);
  assert.ok(Math.abs(chunks.data.length/(48000*2*2)-2.4)<0.02);
  assert.match(source,/Qt\.resolvedUrl\("assets\/sounds\/quiet-breath\.wav"\)/);
});

function qmlFunction(name) {
  const start = source.indexOf('    function ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n    }', start) + 6);
}

function harness() {
  const commands = [];
  const context = vm.createContext({
    root: { chimeFilePath: '/plugin with spaces/assets/sounds/soft-focus-cue.wav' },
    runShellCommand: command => commands.push(command)
  });
  for (const name of ['chimePlaybackCommand', 'playChime', 'playChimeTimes']) {
    vm.runInContext(qmlFunction(name), context);
  }
  return { context, commands };
}

// mpv and PulseAudio map stream volume cubically: --volume=20 is -42 dB, which
// left the already soft cue at about -58 dBFS, effectively silent.
const LEVELS = [
  { mpv: 100, paplay: 65536, pw: '1' },
  { mpv: 115, paplay: 75366, pw: '1.52' },
  { mpv: 130, paplay: 85197, pw: '2.2' }
];

for (const [index, level] of LEVELS.entries()) {
  test(`cue level ${index + 1} uses the same loudness in every audio player`, () => {
    const { context } = harness();
    const command = context.chimePlaybackCommand(index + 1);
    assert.match(command, new RegExp(`mpv --really-quiet --no-video --volume-max=130 --volume=${level.mpv} `));
    assert.match(command, new RegExp(`paplay --volume=${level.paplay} `));
    assert.match(command, new RegExp(`pw-play --volume=${level.pw.replace('.', '\\.')} `));
    assert.doesNotMatch(command, /wpctl|pactl|amixer/, 'never touches the system volume');
    assert.ok(command.includes("'/plugin with spaces/assets/sounds/soft-focus-cue.wav'"), command);
  });
}

test('phase and reminder cues play at the base level; overtime escalates', () => {
  const { context, commands } = harness();
  context.playChime();
  context.playChimeTimes(1);
  context.playChimeTimes(3);
  context.playChimeTimes(14);
  assert.equal(commands.length, 4);
  assert.match(commands[0], /--volume=100 /);
  assert.equal(commands[1].match(/then mpv /g).length, 1);
  assert.match(commands[1], /--volume=100 /);
  // Level 3 and anything past it: three plays at the loudest level.
  for (const command of commands.slice(2)) {
    assert.equal(command.match(/then mpv /g).length, 3, command);
    assert.doesNotMatch(command, /--volume=(100|115) /);
    assert.match(command, /--volume=130 /);
  }
  assert.doesNotMatch(commands.join('\n'), /complete\.oga/);
});

test('the approved musical cue is bundled with the plugin', () => {
  const audio = readFileSync(cue);
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(audio.toString('ascii', 8, 12), 'WAVE');
  assert.match(source, /Qt\.resolvedUrl\("assets\/sounds\/soft-focus-cue\.wav"\)/);
});

const tools = ['mpv', 'ffmpeg'].every(tool => !spawnSync(tool, ['--version']).error);
test('rendered cues are audible, get louder per level and never clip', {
  skip: tools ? false : 'mpv and ffmpeg are required to render the cue'
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'focus-cue-'));
  try {
    const { context } = harness();
    const levels = [1, 2, 3].map(level => {
      // Render exactly the options the player would get, into a file instead
      // of the sound card, then measure it.
      const options = context.chimePlaybackCommand(level).match(/then mpv ([^']+)'/)[1].trim().split(/\s+/);
      const out = join(dir, `level${level}.wav`);
      const render = spawnSync('mpv', [...options, '--ao=pcm', `--ao-pcm-file=${out}`, cue], { encoding: 'utf8' });
      assert.equal(render.status, 0, render.stderr);
      const stats = spawnSync('ffmpeg', ['-hide_banner', '-i', out, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
      return {
        mean: Number(stats.match(/mean_volume: (-?[\d.]+) dB/)[1]),
        peak: Number(stats.match(/max_volume: (-?[\d.]+) dB/)[1])
      };
    });
    t.diagnostic(JSON.stringify(levels));
    // Old freedesktop ding: mean -23 dB, peak -3 dB. The cue stays gentler
    // at its base level but is clearly audible.
    assert.ok(levels[0].mean > -30, `level 1 too quiet: ${levels[0].mean} dB`);
    assert.ok(levels[0].peak < -10, `level 1 should stay soft: ${levels[0].peak} dB`);
    assert.ok(levels[1].mean > levels[0].mean + 2);
    assert.ok(levels[2].mean > levels[1].mean + 2);
    assert.ok(levels[2].peak < -1, `level 3 clips: ${levels[2].peak} dB`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
