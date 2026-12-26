// An A-minor arpeggio with a bass note on each beat, synthesized in the browser: no audio files to ship.
const lead = [69, 72, 76, 81, 76, 72, 67, 71, 74, 79, 74, 71, 65, 69, 72, 77];
const bass = [45, 43, 41, 40];

let context: AudioContext | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

function blip(midi: number, type: OscillatorType, volume: number, seconds: number) {
  const now = context!.currentTime;
  const oscillator = context!.createOscillator();
  const gain = context!.createGain();
  oscillator.type = type;
  oscillator.frequency.value = 440 * 2 ** ((midi - 69) / 12);
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
  oscillator.connect(gain).connect(context!.destination);
  oscillator.start(now);
  oscillator.stop(now + seconds);
}

export function startChiptune() {
  if (timer) return;
  context ??= new AudioContext();
  void context.resume();
  let step = 0;
  timer = setInterval(() => {
    blip(lead[step % lead.length]!, "square", 0.03, 0.11);
    if (step % 4 === 0) blip(bass[Math.floor(step / 16) % bass.length]!, "triangle", 0.12, 0.4);
    step++;
  }, 120);
}

export function stopChiptune() {
  clearInterval(timer);
  timer = undefined;
}
