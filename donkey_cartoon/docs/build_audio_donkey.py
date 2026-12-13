#!/usr/bin/env python3
"""THE DONKEY APOCALYPSE — audio-only build script (editable "project").

Pipeline: espeak-ng (Arabic) -> per-segment damage chain (hoarse, gargle, metal,
pitch jumps, stutter, cross-synthesis with the REAL donkey bray) -> stems -> mix.
Run:  python3 -I build_donkey.py     (needs numpy, scipy, soundfile, espeak-ng, ffmpeg)
Everything random is seeded, so the render is reproducible.
"""
import json, os, subprocess, sys
import numpy as np, soundfile as sf
from scipy import signal

SR = 44100
HERE = os.path.dirname(os.path.abspath(__file__))
STEMS = os.path.join(HERE, "stems"); os.makedirs(STEMS, exist_ok=True)
TMP = os.path.join(HERE, "work_tmp"); os.makedirs(TMP, exist_ok=True)
rng = np.random.default_rng(1914)

# ---------------------------------------------------------------- real bray
bray_full, bsr = sf.read(os.path.join(HERE, "assets_raw/mixkit-donkey-crying-310.wav"))
assert bsr == SR
bray_full = bray_full.mean(1)
def cut(a, b, fade=0.02):
    x = bray_full[int(a*SR):int(b*SR)].copy()
    n = int(fade*SR); x[:n] *= np.linspace(0, 1, n); x[-n:] *= np.linspace(1, 0, n)
    return x
BRAY = {                                   # cut points (s) inside the 12.27 s recording
    "hee":  cut(4.35, 6.55),               # first long "hee"
    "haw":  cut(7.50, 8.35),
    "haw2": cut(9.30, 10.25),
    "full": cut(4.30, 11.60, 0.04),        # whole hee-haw phrase
}
bray_short = sf.read(os.path.join(HERE, "assets_raw/donkey-bray-36757.mp3"))[0]
bray_short = bray_short.mean(1) if bray_short.ndim > 1 else bray_short
bray_short = signal.resample_poly(bray_short, SR, 24000)
BRAY["pix"] = bray_short
carrier = bray_full[int(4.3*SR):int(11.6*SR)]          # carrier for cross-synthesis

def rs(x, f):                               # naive resample (pitch+speed by factor f)
    n = max(8, int(len(x)/f)); return np.interp(np.linspace(0, len(x)-1, n), np.arange(len(x)), x)
def norm(x, peak=0.8): m = np.abs(x).max(); return x*(peak/m) if m > 0 else x
def env(x, ms=15):
    n = max(1, int(SR*ms/1000)); return np.sqrt(np.convolve(x**2, np.ones(n)/n, "same"))

# ---------------------------------------------------------------- TTS
SPEED_BOOST = 35
def tts(text, speed, pitch):
    speed = speed + SPEED_BOOST
    f = os.path.join(TMP, "t.wav")
    subprocess.run(["espeak-ng", "-v", "ar", "-s", str(speed), "-p", str(pitch), "-g", "2", "-w", f, text], check=True)
    x, sr = sf.read(f); x = signal.resample_poly(x, SR, sr)
    return norm(x, 0.7)

# ---------------------------------------------------------------- damage chain
def hoarse(x, amt):
    e = env(x, 8); n = rng.standard_normal(len(x))
    n = signal.sosfilt(signal.butter(2, [900, 5000], "bp", fs=SR, output="sos"), n)
    y = x + amt*3.0*e*n/ (np.abs(n).max()+1e-9)*np.abs(x).max()
    g = 1 + 6*amt; return np.tanh(g*y)/np.tanh(g)           # rasp via soft clip

def gargle(x, depth, hz=32):
    t = np.arange(len(x))/SR
    am = 1 - depth*(0.5+0.5*np.sign(np.sin(2*np.pi*hz*t))*np.abs(np.sin(2*np.pi*hz*t))**0.6)
    y = x*am
    bub = signal.sosfilt(signal.butter(2, [200, 700], "bp", fs=SR, output="sos"), rng.standard_normal(len(x)))
    return y + 0.12*depth*env(x, 30)*bub/(np.abs(bub).max()+1e-9)*np.abs(x).max()*2

def metal(x, mix):                          # "old engine" throat: ring mod + short comb
    t = np.arange(len(x))/SR
    r = x*np.sin(2*np.pi*95*t); d = int(SR*0.0035)
    c = x.copy(); c[d:] += 0.7*x[:-d]
    return (1-mix)*x + mix*(0.6*r + 0.4*c)

def jumps(x, strength):                      # sudden pitch/speed changes between chunks
    out, i = [], 0
    while i < len(x):
        L = int(SR*rng.uniform(0.18, 0.5)); ch = x[i:i+L]; i += L
        f = np.exp(rng.normal(0, 0.14*strength)); ch = rs(ch, f)
        n = min(400, len(ch)//4); ch[:n] *= np.linspace(0, 1, n); ch[-n:] *= np.linspace(1, 0, n)
        out.append(ch)
    return np.concatenate(out)

def stutter(x, n_events):                    # repeat tiny grains (T-t-t-tongue)
    x = x.copy()
    starts = sorted(rng.uniform(0.05, 0.85, n_events)*len(x))[::-1]
    for s in starts:
        s = int(s); g = int(SR*rng.uniform(0.05, 0.09)); grain = x[s:s+g].copy()
        n = len(grain)//6; grain[:n] *= np.linspace(0, 1, n); grain[-n:] *= np.linspace(1, 0, n)
        rep = np.concatenate([grain, np.zeros(int(SR*0.025))]*int(rng.integers(2, 4)))
        x = np.concatenate([x[:s+g], rep, x[s+g:]])
    return x

def stretch_vowels(x, n_events):             # random held notes via overlap-add looping
    x = x.copy(); e = env(x, 20)
    for _ in range(n_events):
        s = int(rng.uniform(0.1, 0.8)*len(x))
        j = np.argmax(e[s:s+int(SR*0.4)]) + s
        g = int(SR*0.045); grain = x[j:j+g]*np.hanning(g)
        rep = np.zeros(int(SR*rng.uniform(0.25, 0.6)))
        for k in range(0, len(rep)-g, g//2): rep[k:k+g] += grain
        x = np.concatenate([x[:j], rep*0.9, x[j+g:]])
    return x

def cross_synth(x, mix):                     # give the voice a real-bray timbre
    n = len(x); c = np.resize(carrier, n)
    nper = 2048; hop = 512
    _, _, X = signal.stft(x, SR, nperseg=nper, noverlap=nper-hop)
    _, _, C = signal.stft(c, SR, nperseg=nper, noverlap=nper-hop)
    Xm = np.abs(X); k = np.ones(9)/9
    Xs = np.apply_along_axis(lambda v: np.convolve(v, k, "same"), 0, Xm)   # spectral envelope
    Cm = np.apply_along_axis(lambda v: np.convolve(v, np.ones(9)/9, "same"), 0, np.abs(C)) + 1e-6
    Y = (C/Cm) * Xs
    _, y = signal.istft(Y, SR, nperseg=nper, noverlap=nper-hop); y = y[:n]
    y = norm(y, np.abs(x).max())
    return (1-mix)*x + mix*y

def radio(x, amt):                           # intermittent radio crackle
    n = rng.standard_normal(len(x))
    n = signal.sosfilt(signal.butter(2, [1500, 7000], "bp", fs=SR, output="sos"), n)
    gate = (signal.sosfilt(signal.butter(1, 12, fs=SR, output="sos"), rng.standard_normal(len(x))) > 0.9).astype(float)
    return x + amt*0.5*gate*n/(np.abs(n).max())

# ---------------------------------------------------------------- synthetic SFX (generated here, not recorded)
def hooves(n, gap=0.17, f0=520):
    out = np.zeros(int(SR*(n*gap+0.3)))
    for i in range(n):
        t = np.arange(int(SR*0.12))/SR; f = f0*(1.15 if i % 2 else 1.0)
        h = np.sin(2*np.pi*f*t)*np.exp(-t*45) + 0.6*np.sin(2*np.pi*f*2.3*t)*np.exp(-t*70)
        h += 0.5*signal.sosfilt(signal.butter(2, [800, 4000], "bp", fs=SR, output="sos"), rng.standard_normal(len(t)))*np.exp(-t*90)
        s = int(SR*(i*gap + rng.uniform(-0.012, 0.012)))
        s = max(s, 0); out[s:s+len(h)] += h*(0.8 if i % 2 else 1.0)
    return norm(out, 0.5)

def whistle(dur=1.4):                        # "jet engine trying to take off"
    t = np.arange(int(SR*dur))/SR
    f = 380 + 3600*(t/dur)**2.2; ph = 2*np.pi*np.cumsum(f)/SR
    y = np.sin(ph)*0.5 + 0.2*np.sin(2*ph)
    y += 0.25*signal.sosfilt(signal.butter(2, [1500, 6000], "bp", fs=SR, output="sos"), rng.standard_normal(len(t)))
    a = np.minimum(1, t/0.15)*np.minimum(1, (dur-t)/0.25)
    return norm(y*a, 0.35)

def static(dur=1.0):
    n = signal.sosfilt(signal.butter(2, [800, 8000], "bp", fs=SR, output="sos"), rng.standard_normal(int(SR*dur)))
    g = (signal.sosfilt(signal.butter(1, 25, fs=SR, output="sos"), rng.standard_normal(len(n))) > 0.5)
    return norm(n*g, 0.3)

def gargle_sfx(dur=0.9):
    t = np.arange(int(SR*dur))/SR
    n = signal.sosfilt(signal.butter(2, [150, 900], "bp", fs=SR, output="sos"), rng.standard_normal(len(t)))
    am = 0.5+0.5*np.sin(2*np.pi*(18+10*np.sin(2*np.pi*3*t))*t)
    return norm(n*am*np.hanning(len(t)), 0.35)

# ---------------------------------------------------------------- the script (segments)
# fx keys: hoarse,gargle,metal,jumps,stutter,stretch,xs(cross-synth mix),radio
SEG = [
 dict(id="01", text="أَيُّهَا السَّادَةُ وَالسَّيِّدَاتُ! أَنَا الحِمَارُ الفَصِيحُ! أَفْصَحُ مِنْ سِيبَوَيْهِ، وَأَعْظَمُ مُهَنْدِسِ حَوَاسِيبَ فِي التَّارِيخِ!",
      speed=135, pitch=15, fx=dict(hoarse=.35, gargle=.25, metal=.2, jumps=.6, stutter=2, stretch=1, xs=.35),
      pre=["whistle"], post=["bray:hee"], gap=.5),
 dict(id="02", text="عِشْتُ الحَرْبَيْنِ العَالَمِيَّتَيْنِ، وَمَرَرْتُ بِكُلِّ الكَوَارِثِ وَالأَمْرَاضِ... وَلَمْ أَرَ كَارِثَةً كَحَاسُوبِ دِيلْ أُوبْتِيبْلِكْسَ سَبْعَةِ آلَافٍ وَعَشَرَة!",
      speed=140, pitch=10, fx=dict(hoarse=.4, gargle=.4, metal=.25, jumps=.7, stutter=3, stretch=1, xs=.35),
      pre=[], post=["hooves:3"], gap=.45),
 dict(id="03", text="المُشْكِلَةُ بَسِيطَةٌ وَمُعَقَّدَةٌ: الجِهَازُ لَا يَسْتَجِيبُ لِلتَّشْغِيلِ... أَحْيَانًا! يَعْمَلُ، ثُمَّ يَسْكُتُ، ثُمَّ يَتَجَاهَلُنِي كَأَنَّنِي حِمَار!",
      speed=150, pitch=25, fx=dict(hoarse=.45, gargle=.3, metal=.3, jumps=.8, stutter=3, stretch=2, xs=.3, radio=.5),
      pre=[], post=["bray:haw"], gap=.45),
 dict(id="04", text="جَرَّبْنَا كَابِلَاتٍ كَثِيرَةً، حَتَّى كَابِلًا يُشَغِّلُ حَاسُوبًا آخَرَ بِلَا شَكْوَى. وَجَرَّبْنَا مَآخِذَ الحَائِطِ المُخْتَلِفَةَ، مُبَاشَرَةً، وَبِدُونِ الوَصْلَةِ الكَهْرَبَائِيَّةِ!",
      speed=155, pitch=18, fx=dict(hoarse=.4, gargle=.35, metal=.35, jumps=.9, stutter=4, stretch=2, xs=.3),
      pre=[], post=["gargle"], gap=.4),
 dict(id="05", text="وَالأَجْهِزَةُ الكَهْرَبَائِيَّةُ الأُخْرَى تَعْمَلُ بِصُورَةٍ طَبِيعِيَّةٍ... تَضْحَكُ عَلَيْنَا، وَتَعْمَلُ!",
      speed=145, pitch=8, fx=dict(hoarse=.5, gargle=.5, metal=.2, jumps=.7, stutter=2, stretch=2, xs=.35),
      pre=[], post=["bray:haw2"], gap=.45),
 dict(id="06", text="ثُمَّ جَاءَ اخْتِبَارُ مُزَوِّدِ الطَّاقَةِ! ضَغَطْنَا الزِّرَّ الخَلْفِيَّ، فَأَضَاءَ الضَّوْءُ الأَخْضَرُ، وَدَارَتِ المِرْوَحَةُ! وَعِنْدَمَا تَرَكْنَا الزِّرَّ... تَوَقَّفَتْ! مَسْرَحِيَّةٌ مِنْ فَصْلٍ وَاحِدٍ!",
      speed=150, pitch=30, fx=dict(hoarse=.4, gargle=.3, metal=.4, jumps=1.0, stutter=4, stretch=2, xs=.3, radio=.6),
      pre=["static"], post=["whistle"], gap=.35),
 dict(id="07", text="لَكِنَّ هَذَا الِاخْتِبَارَ لَا يُثْبِتُ سَلَامَةَ المُزَوِّدِ تَحْتَ الحِمْلِ! أَنَا خَبِيرٌ، وَأَعْرِفُ مَا أَقُولُ... أَظُنُّ!",
      speed=140, pitch=12, fx=dict(hoarse=.45, gargle=.45, metal=.25, jumps=.7, stutter=3, stretch=2, xs=.35),
      pre=[], post=["hooves:4"], gap=.4),
 dict(id="08", text="وَفِي مَحَلِّ الإِصْلَاحِ، اشْتَغَلَ الحَاسُوبُ أَمَامَ المُصَلِّحِ كَالمَلِكِ! فَلَمَّا عُدْنَا بِهِ إِلَى البَيْتِ، تَوَقَّفَ كَأَنَّهُ فِي إِضْرَابٍ! وَالدَّوْرَةُ تَتَكَرَّرُ... وَتَتَكَرَّرُ... وَتَتَكَرَّرُ!",
      speed=150, pitch=22, fx=dict(hoarse=.4, gargle=.35, metal=.35, jumps=.9, stutter=5, stretch=3, xs=.3),
      pre=[], post=["bray:hee", "gargle"], gap=.5),
 dict(id="09", text="فَحَصْنَا الفَحْصَ بِالفَحْصِ، فَخَرَجَ الفَحْصُ مِنَ الفَحْصِ يَطْلُبُ فَحْصًا آخَرَ! المَذَرْبُورْدُ دَخَلَتْ فِي حَالَةِ تَأَمُّلٍ فَلْسَفِيٍّ، وَمُزَوِّدُ الطَّاقَةِ قَدَّمَ اسْتِقَالَتَهُ دُونَ سَابِقِ إِنْذَارٍ!",
      speed=160, pitch=35, fx=dict(hoarse=.45, gargle=.3, metal=.45, jumps=1.1, stutter=5, stretch=3, xs=.3, radio=.7),
      pre=["static"], post=["hooves:5"], gap=.4),
 dict(id="10", text="الحَاسُوبُ مِشْكِلَ خَلَّاتْ أَنَنِي... مَذْرَبُورْدُو تَخَرْبَطَ، طَاقَتُهُ نَفْنَفَتْ، وَالكَابِلُ تَكَلْبَلَ، وَالمُعَالِجُ تَمَعْلَجَ، وَالمِرْوَحَةُ تَمَرْوَحَتْ، وَالنِّظَامُ تَنَظَّمَ بِغَيْرِ نِظَامٍ!",
      speed=175, pitch=40, fx=dict(hoarse=.55, gargle=.4, metal=.55, jumps=1.4, stutter=7, stretch=2, xs=.4, radio=.8),
      pre=["whistle"], post=["bray:haw", "bray:haw2"], gap=.5),
 dict(id="11", text="طَبْعًا، هَذَا كَلَامٌ مَجَازِيٌّ! لَا أَجْزِمُ بِالعُطْلِ، وَلَا تَشْتَرُوا قِطْعَةً قَبْلَ التَّشْخِيصِ!",
      speed=140, pitch=10, fx=dict(hoarse=.4, gargle=.4, metal=.2, jumps=.6, stutter=2, stretch=1, xs=.3),
      pre=[], post=[], gap=.4),
 dict(id="12", text="نَصِيحَةُ الخَبِيرِ: لَا يَكْفِي أَنْ يَشْتَغِلَ الجِهَازُ مَرَّةً وَاحِدَةً! نُرِيدُ تَشْغِيلًا وَإِطْفَاءً مُتَكَرِّرًا، وَقِيَاسَ جُهْدِ الِاسْتِعْدَادِ، وَإِشَارَةِ التَّشْغِيلِ، وَمَخَارِجِ الطَّاقَةِ تَحْتَ الحِمْلِ، وَتَجْرِبَةَ مُزَوِّدٍ سَلِيمٍ مُتَوَافِقٍ، ثُمَّ فَحْصَ زِرِّ التَّشْغِيلِ وَالكَابِلِ الأَمَامِيِّ، وَبَعْدَ ذَلِكَ فَقَطْ... اللَّوْحَةَ الأُمَّ!",
      speed=150, pitch=14, fx=dict(hoarse=.35, gargle=.3, metal=.3, jumps=.5, stutter=3, stretch=2, xs=.3, radio=.3),
      pre=[], post=["hooves:3"], gap=.45),
 dict(id="13", text="وَلْيَقُمْ بِالقِيَاسَاتِ فَنِّيٌّ مُؤَهَّلٌ، وَلَا تَفْتَحُوا مُزَوِّدَ الطَّاقَةِ بِحَوَافِرِكُمْ!",
      speed=135, pitch=8, fx=dict(hoarse=.4, gargle=.35, metal=.2, jumps=.5, stutter=2, stretch=1, xs=.3),
      pre=[], post=[], gap=.7),
 dict(id="14", text="وَالسَّلَامُ عَلَيْكُمْ وَرَحْمَةُ اللَّهِ وَبَرَكَاتُهُ...",
      speed=115, pitch=5, fx=dict(hoarse=.3, gargle=.2, metal=.1, jumps=.2, stutter=0, stretch=1, xs=.25),
      pre=[], post=[], gap=.9),
]

def process(seg):
    f = seg["fx"]; x = tts(seg["text"], seg["speed"], seg["pitch"])
    x = rs(x, 0.96)                                   # a little lower & slower
    if f.get("stretch"): x = stretch_vowels(x, f["stretch"])
    if f.get("stutter"): x = stutter(x, f["stutter"])
    if f.get("jumps"):   x = jumps(x, f["jumps"])
    x = cross_synth(x, f["xs"])
    x = metal(x, f["metal"]); x = gargle(x, f["gargle"]); x = hoarse(x, f["hoarse"])
    if f.get("radio"):   x = radio(x, f["radio"])
    x = signal.sosfilt(signal.butter(2, 140, "hp", fs=SR, output="sos"), x)
    x = signal.sosfilt(signal.butter(2, 7500, "lp", fs=SR, output="sos"), x)
    return norm(x, 0.7)

def sfx(name):
    k, _, a = name.partition(":")
    if k == "bray":    return norm(BRAY[a], 0.85)
    if k == "hooves":  return hooves(int(a))
    if k == "whistle": return whistle()
    if k == "static":  return static()
    if k == "gargle":  return gargle_sfx()
    raise KeyError(name)

def place(track, x, t):
    s = int(t*SR); need = s+len(x)+1
    if need > len(track): track = np.concatenate([track, np.zeros(need-len(track))])
    track[s:s+len(x)] += x; return track

def main():
    voice = np.zeros(1); bray = np.zeros(1); fx = np.zeros(1); cues = []
    t = 0.6
    for seg in SEG:
        for name in seg["pre"]:
            y = sfx(name); tr = "fx"
            fx = place(fx, y, t); cues.append(dict(t=round(t, 2), seg=seg["id"], kind=name, track=tr)); t += len(y)/SR*0.7
        v = process(seg); voice = place(voice, v, t)
        cues.append(dict(t=round(t, 2), seg=seg["id"], kind="voice", dur=round(len(v)/SR, 2), text=seg["text"]))
        t += len(v)/SR + 0.1
        for name in seg["post"]:
            y = sfx(name)
            if name.startswith("bray"):
                bray = place(bray, y, t); tr = "bray"
            else:
                fx = place(fx, y, t); tr = "fx"
            cues.append(dict(t=round(t, 2), seg=seg["id"], kind=name, track=tr)); t += len(y)/SR + 0.05
        t += seg["gap"]
    # finale: chaotic, layered real brays (pitch-shifted copies of the real recording)
    full = BRAY["full"]; t_end = t + 0.2
    bray = place(bray, norm(full, 0.85), t_end)
    for f_, d_, g_ in [(0.8, 0.9, .5), (1.25, 1.7, .4), (0.65, 2.6, .35), (1.1, 3.8, .45)]:
        bray = place(bray, norm(rs(full, f_), 0.85)*g_, t_end+d_)
    fx = place(fx, hooves(8, 0.13), t_end+1.0); fx = place(fx, whistle(1.8), t_end+4.2)
    cues.append(dict(t=round(t_end, 2), seg="END", kind="finale_bray_chaos", track="bray"))
    # fade finale tail
    L = max(len(voice), len(bray), len(fx)); L += int(SR*1.2)
    def pad(a): return np.concatenate([a, np.zeros(L-len(a))])
    voice, bray, fx = pad(voice), pad(bray), pad(fx)
    # levels: voice leads, bray punchy but capped, fx under
    mix = 0.95*voice + 0.75*bray + 0.5*fx
    tail = int(SR*2.0); mix[-tail:] *= np.linspace(1, 0, tail)
    for name, a in [("voice_processed", voice), ("bray_real", bray), ("fx_synth", fx)]:
        sf.write(os.path.join(STEMS, name+".wav"), norm(a, 0.9), SR, subtype="PCM_24")
    sf.write(os.path.join(HERE, "work_tmp/mix_raw.wav"), mix, SR, subtype="FLOAT")
    json.dump(dict(sr=SR, cues=cues, total_s=round(L/SR, 1)), open(os.path.join(HERE, "cue_sheet.json"), "w"), ensure_ascii=False, indent=1)
    print("total seconds:", round(L/SR, 1))

if __name__ == "__main__":
    main()
