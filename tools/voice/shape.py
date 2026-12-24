"""The small changes made to a line after it was synthesized: only what the model cannot be asked for.

- drift: from a place in the line to its end, the voice gets slower, quieter and duller, a little more with every
  moment ("起きてるよぉ……たぶん。": falling asleep while speaking). No step anywhere.
- calm: the loudest moments are brought nearer the line's usual level by a share (0.2: a fifth), slowly enough that
  no syllable pumps. This is "the lift of the voice, a fifth less" for loudness; pitch is not touched here.
- lift: one word a little louder with soft edges (a word that carries the line's will).

All work on float32 mono at RATE and never change pitch.
"""
import numpy as np

RATE = 48000


def level(wave, size=0.03):
    """Short-term level in dB, one value every 10 ms."""
    hop, width = RATE // 100, int(size * RATE)
    padded = np.concatenate([np.zeros(width // 2, np.float32), wave, np.zeros(width, np.float32)])
    power = np.cumsum(padded.astype(np.float64) ** 2)
    index = np.arange(0, len(wave), hop)
    mean = (power[index + width] - power[index]) / width
    return 10 * np.log10(np.maximum(mean, 1e-10))


def spoken(wave, floor=-38.0, gap=0.12):
    """[(start, end) in samples] of the stretches with a voice in them, joined over gaps shorter than `gap`."""
    loud = level(wave) > max(floor, level(wave).max() - 40)
    hop, parts, start, quiet = RATE // 100, [], None, 0
    for i, on in enumerate(loud):
        if on:
            start, quiet = (i if start is None else start), 0
        elif start is not None:
            quiet += 1
            if quiet * hop >= gap * RATE:
                parts.append((start * hop, (i - quiet + 1) * hop))
                start, quiet = None, 0
    if start is not None:
        parts.append((start * hop, (len(loud) - quiet) * hop))
    return parts


def smooth(values, width):
    kernel = np.hanning(max(3, width | 1))
    kernel /= kernel.sum()
    return np.convolve(np.pad(values, (len(kernel) // 2,) * 2, mode="edge"), kernel, mode="valid")[:len(values)]


def slower(wave, start, rate_end, curve=1.0):
    """The wave with its speed going from 1 at `start` to `rate_end` (below 1: slower) at its end, by overlap-add of
    40 ms windows placed where they fit best (WSOLA), so that pitch stays."""
    start = int(start)
    if rate_end >= 0.999 or start >= len(wave) - RATE // 10:
        return wave
    size, hop, seek = int(0.04 * RATE), int(0.01 * RATE), int(0.008 * RATE)
    source = wave[start:].astype(np.float32)
    window = np.hanning(size).astype(np.float32)
    out, weight, position, placed, last = [], [], 0.0, 0, None
    total = len(source)
    frames = []
    while position + size + seek < total:
        centre = int(position)
        if last is not None and centre > seek:
            target = last  # the natural continuation of the frame placed before
            best, score = centre, -np.inf
            for shift in range(-seek, seek + 1, 4):
                piece = source[centre + shift:centre + shift + size]
                value = float(np.dot(piece, target)) / (np.linalg.norm(piece) * np.linalg.norm(target) + 1e-9)
                if value > score:
                    best, score = centre + shift, value
            centre = best
        frames.append(source[centre:centre + size] * window)
        nxt = source[centre + hop:centre + hop + size]
        last = nxt if len(nxt) == size else None
        progress = min(1.0, position / max(1, total - size)) ** curve
        position += hop * (1 + (rate_end - 1) * progress)
    result = np.zeros(len(frames) * hop + size, np.float32)
    norm = np.zeros_like(result)
    for i, frame in enumerate(frames):
        result[i * hop:i * hop + size] += frame
        norm[i * hop:i * hop + size] += window
    result /= np.maximum(norm, 1e-3)
    fade = min(hop * 2, len(result), start)
    head = wave[:start].copy()
    if fade:
        ramp = np.linspace(0, 1, fade, dtype=np.float32)
        result[:fade] = result[:fade] * ramp + wave[start:start + fade] * (1 - ramp)
    return np.concatenate([head, result])


def drift(wave, start, slow=1.3, quiet=-8.0, dull=0.6):
    """From `start` (samples) on: down to 1/slow of the speed, `quiet` dB and a share `dull` of a muffled copy at the end."""
    out = slower(wave, start, 1 / slow)
    start = int(start)
    span = len(out) - start
    if span <= 0:
        return out
    ramp = np.linspace(0, 1, span, dtype=np.float32) ** 1.2
    tail = out[start:]
    if dull:
        # one-pole low-pass at about 1.6 kHz: the mouth closing, the voice going into the pillow
        alpha = float(np.exp(-2 * np.pi * 1600 / RATE))
        low = np.empty_like(tail)
        state = 0.0
        for i, sample in enumerate(tail):
            state = (1 - alpha) * sample + alpha * state
            low[i] = state
        tail = tail * (1 - dull * ramp) + low * (dull * ramp)
    out = out.copy()
    out[start:] = tail * 10 ** (quiet * ramp / 20)
    return out


def calm(wave, share=0.2, above=1.5):
    """Bring what is louder than the line's usual level nearer to it by `share` of the excess (in dB)."""
    if share <= 0:
        return wave
    db = level(wave, 0.05)
    voiced = db > db.max() - 30
    if voiced.sum() < 10:
        return wave
    usual = float(np.median(db[voiced]))
    excess = np.maximum(db - usual - above, 0.0)
    gain = smooth(-share * excess, 25)  # 250 ms: slower than a syllable
    return (wave * 10 ** (np.interp(np.arange(len(wave)), np.arange(len(gain)) * (RATE // 100), gain) / 20)).astype(np.float32)


def lift(wave, start, end, db=1.5, edge=0.06):
    """A stretch a little louder, with soft edges."""
    gain = np.zeros(len(wave), np.float32)
    a, b, e = int(start), int(end), int(edge * RATE)
    gain[a:b] = db
    gain = smooth(gain[::RATE // 1000], e * 1000 // RATE * 2)
    return (wave * 10 ** (np.interp(np.arange(len(wave)), np.arange(len(gain)) * (RATE // 1000), gain) / 20)).astype(np.float32)


def end_rise(wave, span=0.3):
    """How many semitones the pitch goes up over the last `span` seconds of voice: above about +1.5 is a question."""
    parts = spoken(wave)
    if not parts:
        return 0.0
    end = parts[-1][1]
    piece = wave[max(0, end - int(1.0 * RATE)):end]
    size, hop = 2048, 480
    if len(piece) < size * 2:
        return 0.0
    frames = np.lib.stride_tricks.sliding_window_view(piece, size)[::hop]
    spectrum = np.fft.rfft((frames - frames.mean(axis=1, keepdims=True)) * np.hanning(size), 4096, axis=1)
    corr = np.fft.irfft(np.abs(spectrum) ** 2, axis=1)
    low, high = RATE // 600, RATE // 120
    lag = low + np.argmax(corr[:, low:high], axis=1)
    strength = corr[np.arange(len(frames)), lag] / np.maximum(corr[:, 0], 1e-9)
    loud = np.sqrt((frames ** 2).mean(axis=1))
    keep = (strength > 0.45) & (loud > 0.3 * loud.max())
    pitch = (RATE / lag)[keep]
    if len(pitch) < 8:
        return 0.0
    tail = pitch[-max(3, int(span * 0.35 * RATE / hop)):]
    before = pitch[-max(8, int(span * RATE / hop)):-len(tail)]
    if not len(before):
        return 0.0
    return float(12 * np.log2(np.median(tail) / np.median(before)))


def raise_end(wave, semitones=3.0, span=0.24):
    """The last `span` seconds of voice glide up by `semitones` (a question that the model said flat): the samples
    are read a little faster and faster, as a hand speeding a record, so nothing is cut and nothing repeats."""
    parts = spoken(wave)
    if not parts:
        return wave
    end = parts[-1][1]
    start = max(parts[-1][0], end - int(span * RATE))
    length = end - start
    if length < RATE // 20:
        return wave
    top = 2 ** (semitones / 12)
    read, position = [], 0.0
    while position < length - 1:
        read.append(position)
        progress = position / length
        position += 1 + (top - 1) * (0.5 - 0.5 * np.cos(np.pi * progress))  # eases in and out
    read = np.array(read)
    piece = wave[start:end]
    low = read.astype(int)
    frac = (read - low).astype(np.float32)
    glided = piece[low] * (1 - frac) + piece[np.minimum(low + 1, length - 1)] * frac
    return np.concatenate([wave[:start], glided.astype(np.float32), wave[end:]])
