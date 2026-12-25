// Turns whatever rate the microphone runs at into 8 kHz mono, like a phone line.
class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = new Float32Array(800); // 100 ms
    this.n = 0;
    this.sum = 0;
    this.count = 0;
    this.phase = 0;
  }
  process([input]) {
    const x = input[0];
    if (!x) return true;
    for (const v of x) {
      this.sum += v;
      this.count++;
      this.phase += 8000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.out[this.n++] = this.sum / this.count; // Averaging is the low-pass filter.
      this.sum = this.count = 0;
      if (this.n < this.out.length) continue;
      this.port.postMessage(this.out.slice());
      this.n = 0;
    }
    return true;
  }
}
registerProcessor("tap", Tap);
