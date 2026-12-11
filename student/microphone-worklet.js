// SPDX-License-Identifier: GPL-3.0-or-later
// Resampling adapted from the tinyasr web demo by Denys Karaush and contributors.
class SpeechMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.offset = 0;
    this.previousInput = 0;
    this.previousFiltered = 0;
    this.output = [];
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true;
    const filtered = new Float32Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const before = i > 0 ? channel[i - 1] : this.previousInput;
      const after = i + 1 < channel.length ? channel[i + 1] : channel[i];
      filtered[i] = this.ratio >= 2 ? (before + channel[i] + after) / 3 : channel[i];
    }
    let position = this.offset;
    while (position < channel.length - 1) {
      const index = Math.floor(position);
      const before = index < 0 ? this.previousFiltered : filtered[index];
      this.output.push(before + (filtered[index + 1] - before) * (position - index));
      position += this.ratio;
    }
    this.offset = position - channel.length;
    this.previousInput = channel[channel.length - 1];
    this.previousFiltered = filtered[channel.length - 1];
    if (this.output.length >= 640) {
      const frame = Float32Array.from(this.output);
      this.output = [];
      this.port.postMessage(frame, [frame.buffer]);
    }
    return true;
  }
}

registerProcessor("speech-microphone", SpeechMicrophone);
