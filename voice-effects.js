class VeepaVoiceEffect extends AudioWorkletProcessor {
  constructor() {
    super();
    this.effect = "none";
    this.phase = 0;
    this.writeIndex = 0;
    this.maxDelay = Math.max(32, Math.floor(sampleRate * 0.12));
    this.buffers = [];
    this.port.onmessage = e => { if (e.data && e.data.effect) this.effect = e.data.effect; };
  }
  read(buf, delay) {
    const size = buf.length;
    let pos = this.writeIndex - delay;
    while (pos < 0) pos += size;
    const i0 = Math.floor(pos) % size, i1 = (i0 + 1) % size;
    const frac = pos - Math.floor(pos);
    return buf[i0] * (1 - frac) + buf[i1] * frac;
  }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0];
    if (!input || !input.length || !output || !output.length) return true;
    const n = input[0].length;
    const channels = Math.min(input.length, output.length);
    while (this.buffers.length < channels) this.buffers.push(new Float32Array(this.maxDelay * 4));
    let ratio = 1;
    if (this.effect === "baby") ratio = 1.42;
    else if (this.effect === "woman") ratio = 1.18;
    else if (this.effect === "galan") ratio = 0.88;
    else if (this.effect === "game") ratio = 0.82;
    const pitch = this.effect !== "none";
    const rate = pitch ? Math.abs(1 - ratio) / this.maxDelay : 0;
    for (let i = 0; i < n; i++) {
      const p1 = this.phase;
      const p2 = (p1 + 0.5) % 1;
      const d1 = ratio > 1 ? (1 - p1) * this.maxDelay : p1 * this.maxDelay;
      const d2 = ratio > 1 ? (1 - p2) * this.maxDelay : p2 * this.maxDelay;
      const w1 = Math.sin(Math.PI * p1) ** 2;
      const w2 = 1 - w1;
      for (let c = 0; c < channels; c++) {
        const buf = this.buffers[c];
        const x = input[c][i] || 0;
        buf[this.writeIndex] = x;
        let y = pitch ? this.read(buf, d1) * w1 + this.read(buf, d2) * w2 : x;
        if (this.effect === "game") {
          y = Math.tanh(y * 3.2);
          y = Math.round(y * 18) / 18;
          y *= 0.72 + 0.28 * Math.sin(2 * Math.PI * 32 * (currentFrame + i) / sampleRate);
        } else if (this.effect === "baby") y = Math.tanh(y * 1.15);
        else if (this.effect === "galan") y *= 0.92;
        output[c][i] = y;
      }
      this.writeIndex = (this.writeIndex + 1) % this.buffers[0].length;
      this.phase += rate;
      if (this.phase >= 1) this.phase -= Math.floor(this.phase);
    }
    for (let c = channels; c < output.length; c++) output[c].fill(0);
    return true;
  }
}
registerProcessor("veepa-voice-effect", VeepaVoiceEffect);
