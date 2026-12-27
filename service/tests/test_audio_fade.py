import io

import numpy as np
import soundfile as sf

from voice_service.engines import encode_wav


def test_encode_wav_fades_edges_without_changing_middle():
    samples = np.ones(24000, dtype=np.float32)
    audio, rate = sf.read(io.BytesIO(encode_wav(samples, 24000)), dtype='float32')
    assert rate == 24000
    assert abs(float(audio[0])) < 0.001
    assert abs(float(audio[-1])) < 0.001
    assert float(audio[12000]) > 0.999
