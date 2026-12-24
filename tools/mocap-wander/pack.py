import json, sys
d = json.load(open(sys.argv[1])); step = int(sys.argv[3]) if len(sys.argv) > 3 else 2
idx = list(range(0, d['frames'], step))
r4 = lambda v: round(v, 4)
out = {
  'source': 'QuickMagic: ふらふら_眺める_GirlFBX.fbx（tools/mocap-wander/ で NEMU. の骨に付けかえ）',
  'frameTime': round(step / d['fps'], 5),
  'bones': d['bones'],
  'frames': [{'hips': [r4(v) for v in d['hips'][i]], 'rotations': [[r4(v) for v in q] for q in d['rotations'][i]]} for i in idx],
}
json.dump(out, open(sys.argv[2], 'w'), ensure_ascii=False, separators=(',', ':'))
print(len(idx), 'frames')
