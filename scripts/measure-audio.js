/* global AudioWorkletProcessor, currentFrame, sampleRate, registerProcessor */
class SpeechMonitor extends AudioWorkletProcessor {
  speaking = false;
  consecutive = 0;
  edge = 0;

  process(inputs, outputs) {
    const input = inputs[0][0];
    const output = outputs[0][0];
    if (input) output.set(input);
    const energy = input?.reduce((total, sample) => total + sample * sample, 0) ?? 0;
    const voiced = Math.sqrt(energy / output.length) >= 0.01;
    if (voiced === this.speaking) {
      this.consecutive = 0;
    } else {
      if (!this.consecutive) this.edge = currentFrame;
      this.consecutive += output.length;
      const threshold = this.speaking ? 0.16 : 0.008;
      if (this.consecutive >= sampleRate * threshold) {
        this.speaking = voiced;
        this.consecutive = 0;
        this.port.postMessage({ speaking: voiced, timeMs: this.edge * 1000 / sampleRate });
      }
    }
    return true;
  }
}
registerProcessor('speech-monitor', SpeechMonitor);
