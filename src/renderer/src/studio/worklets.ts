/**
 * The two pieces of audio processing Web Audio has no node for, as the source
 * of one worklet module. It is loaded from a blob rather than a file so it
 * needs no path that differs between the dev server and the packaged app.
 *
 * `hydra-pcm` plays raw samples handed to it - what an output device is
 * playing, captured by the main process - resampling from the device's rate.
 * `hydra-gate` is a noise gate.
 */
export const AUDIO_WORKLETS = `
class HydraPcm extends AudioWorkletProcessor {
  constructor(options) {
    super()
    // Device frames consumed per frame played.
    this.ratio = options.processorOptions.rate / sampleRate
    this.size = 1 << 17
    this.mask = this.size - 1
    this.left = new Float32Array(this.size)
    this.right = new Float32Array(this.size)
    this.write = 0
    this.read = 0
    this.filled = 0
    // Held back a little so an uneven delivery does not become a gap, and
    // trimmed when it grows: the capture and the mix run on separate clocks.
    this.target = options.processorOptions.rate * 0.06
    this.limit = options.processorOptions.rate * 0.3
    this.primed = false
    this.port.onmessage = (event) => this.push(new Float32Array(event.data))
  }

  push(samples) {
    const frames = samples.length >> 1
    for (let i = 0; i < frames; i++) {
      this.left[this.write] = samples[i * 2]
      this.right[this.write] = samples[i * 2 + 1]
      this.write = (this.write + 1) & this.mask
    }
    this.filled += frames
    if (this.filled > this.limit) {
      const drop = Math.floor(this.filled - this.target)
      this.read = (this.read + drop) % this.size
      this.filled -= drop
    }
  }

  process(inputs, outputs) {
    const out = outputs[0]
    const left = out[0]
    const right = out[1] || out[0]
    const frames = left.length
    if (!this.primed) {
      if (this.filled < this.target) return true
      this.primed = true
    }
    // A device with nothing playing sends nothing; that is silence, not a fault.
    if (this.filled < frames * this.ratio + 2) {
      this.primed = false
      return true
    }
    for (let i = 0; i < frames; i++) {
      const whole = Math.floor(this.read)
      const part = this.read - whole
      const a = whole & this.mask
      const b = (whole + 1) & this.mask
      left[i] = this.left[a] + (this.left[b] - this.left[a]) * part
      right[i] = this.right[a] + (this.right[b] - this.right[a]) * part
      this.read += this.ratio
      if (this.read >= this.size) this.read -= this.size
    }
    this.filled -= frames * this.ratio
    return true
  }
}
registerProcessor('hydra-pcm', HydraPcm)

class HydraGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'threshold', defaultValue: -45, minValue: -100, maxValue: 0, automationRate: 'k-rate' }]
  }

  constructor() {
    super()
    this.gain = 0
    this.hold = 0
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0]
    const output = outputs[0]
    if (!input || !input.length) return true
    const frames = input[0].length
    const open = Math.pow(10, parameters.threshold[0] / 20)

    let peak = 0
    for (let c = 0; c < input.length; c++) {
      const channel = input[c]
      for (let i = 0; i < frames; i++) {
        const v = channel[i] < 0 ? -channel[i] : channel[i]
        if (v > peak) peak = v
      }
    }
    // Stays open for a moment after the level drops, so the tail of a word
    // is not clipped; opens fast and closes slowly for the same reason.
    if (peak >= open) this.hold = sampleRate * 0.2
    else this.hold = Math.max(0, this.hold - frames)
    const goal = this.hold > 0 ? 1 : 0
    const step = goal > this.gain ? 1 / (sampleRate * 0.004) : 1 / (sampleRate * 0.15)

    let gain = this.gain
    for (let i = 0; i < frames; i++) {
      if (gain < goal) gain = Math.min(goal, gain + step)
      else if (gain > goal) gain = Math.max(goal, gain - step)
      for (let c = 0; c < output.length; c++) {
        output[c][i] = input[c < input.length ? c : 0][i] * gain
      }
    }
    this.gain = gain
    return true
  }
}
registerProcessor('hydra-gate', HydraGate)
`
