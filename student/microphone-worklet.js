// SPDX-License-Identifier: GPL-3.0-or-later
// Resampling adapted from the tinyasr web demo by dkaraush and contributors.
class SpeechMicrophone extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ratio = sampleRate / 16000;
    this.offset = 0;
    this.previousInput = 0;
    this.previousFiltered = 0;
    this.output = [];
    this.total = 0;
    const maximum = options?.processorOptions?.maxSamples;
    this.maximum = Number.isSafeInteger(maximum) && maximum > 0 && maximum <= 4800000 ? maximum : 4800000;
    this.finished = false;
    this.diagnostics = options?.processorOptions?.diagnostics === true;
    this.rendered = 0;
    this.inputFrames = 0;
    this.nextReport = sampleRate;
    this.port.onmessage = ({ data }) => { if (data?.type === "flush") this.flush(data.id); };
  }

  // Emit the tail and acknowledge on the same ordered port, so PCM always precedes the ack.
  flush(id) {
    // offset === -1 means the next sample lands exactly on the last input sample; anything
    // later would need unseen input, so it is not extrapolated.
    if (!this.finished && this.total < this.maximum && this.offset <= -1 + 1e-9) this.output.push(this.previousFiltered);
    this.finish({ type: "flushed", id });
  }

  finish(message) {
    if (this.output.length) {
      const frame = Float32Array.from(this.output);
      this.port.postMessage(frame, [frame.buffer]);
    }
    this.output = [];
    this.offset = 0;
    this.finished = true;
    this.port.postMessage(message);
  }

  process(inputs) {
    if (this.finished) return false;
    const channel = inputs[0]?.[0];
    if (this.diagnostics) {
      this.rendered += (channel?.length || 128);
      this.inputFrames += channel?.length || 0;
      if (this.rendered >= this.nextReport) {
        this.port.postMessage({ type: "capture_status", inputFrames: this.inputFrames, pcmSamples: this.total });
        this.nextReport += sampleRate;
      }
    }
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
      if (++this.total === this.maximum) {
        this.finish({ type: "limit" });
        return false;
      }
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
