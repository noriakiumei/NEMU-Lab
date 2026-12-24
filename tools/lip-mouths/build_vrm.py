"""Put the lip sync mouths into a VRM whose face is 2D pictures (NEMU., Nelka).

    python build_vrm.py in.vrm lips.png out.vrm

- The mouth atlas (8 x 2 cells) becomes 8 x 4: the old cells stay on top, lips.png (from_art.py) goes under them.
  The mouth plate's UV and every expression that moves it are halved vertically to match.
- Adds the expressions lipA1 lipA2 lipI1 ... lipO2 lipN (app/src/characters/vrm.ts uses them).
- The VRM's own aa ih ou ee oh point at the wide lip mouths, so other VRM apps lip sync with them too.
Running it again on its own output does nothing more (the atlas is already 8 x 4).
"""

import io
import json
import struct
import sys

from PIL import Image

ORDER = ["A1", "A2", "I1", "I2", "U1", "U2", "E1", "E2", "O1", "O2", "N"]
PRESET = {"aa": "A2", "ih": "I2", "ou": "U2", "ee": "E2", "oh": "O2"}
MOUTH_MATERIAL = "M_Mouth"


def read_glb(path):
    data = open(path, "rb").read()
    magic, version, _ = struct.unpack("<4sII", data[:12])
    assert magic == b"glTF" and version == 2, "not a glTF 2 binary"
    length, kind = struct.unpack("<I4s", data[12:20])
    assert kind == b"JSON"
    gltf = json.loads(data[20:20 + length])
    at = 20 + length
    length, kind = struct.unpack("<I4s", data[at:at + 8])
    assert kind == b"BIN\x00"
    return gltf, bytearray(data[at + 8:at + 8 + length])


def write_glb(path, gltf, views):
    """Write the glTF with its buffer views packed again (views: the bytes of each buffer view, in order)."""
    binary = bytearray()
    for view, chunk in zip(gltf["bufferViews"], views):
        binary += b"\x00" * (-len(binary) % 4)
        view["byteOffset"] = len(binary)
        view["byteLength"] = len(chunk)
        binary += chunk
    binary += b"\x00" * (-len(binary) % 4)
    gltf["buffers"][0]["byteLength"] = len(binary)
    text = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    text += b" " * (-len(text) % 4)
    total = 12 + 8 + len(text) + 8 + len(binary)
    with open(path, "wb") as out:
        out.write(struct.pack("<4sII", b"glTF", 2, total))
        out.write(struct.pack("<I4s", len(text), b"JSON") + text)
        out.write(struct.pack("<I4s", len(binary), b"BIN\x00") + binary)


def view_bytes(gltf, binary, index):
    view = gltf["bufferViews"][index]
    start = view.get("byteOffset", 0)
    return bytearray(binary[start:start + view["byteLength"]])


def main(source, lips_path, target):
    gltf, binary = read_glb(source)
    views = [view_bytes(gltf, binary, i) for i in range(len(gltf["bufferViews"]))]
    materials = [m["name"] for m in gltf["materials"]]
    mouth = materials.index(MOUTH_MATERIAL)
    texture = gltf["materials"][mouth]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    image_index = gltf["textures"][texture]["source"]
    image = gltf["images"][image_index]
    atlas = Image.open(io.BytesIO(views[image["bufferView"]])).convert("RGBA")
    if atlas.height * 2 == atlas.width:
        print("already has the lip mouths:", source)
        return
    assert atlas.width == 4 * atlas.height, f"unexpected atlas size {atlas.size}"
    lips = Image.open(lips_path).convert("RGBA")
    assert lips.size == atlas.size, f"lips.png must be {atlas.size}"
    taller = Image.new("RGBA", (atlas.width, atlas.height * 2), (0, 0, 0, 0))
    taller.paste(atlas, (0, 0))
    taller.paste(lips, (0, atlas.height))
    png = io.BytesIO()
    taller.save(png, "PNG", optimize=True)
    views[image["bufferView"]] = bytearray(png.getvalue())

    # The mouth plate's UV: v is halved (its cell is half as tall now)
    halved = set()
    for mesh in gltf["meshes"]:
        for primitive in mesh["primitives"]:
            if primitive.get("material") != mouth:
                continue
            accessor_index = primitive["attributes"]["TEXCOORD_0"]
            if accessor_index in halved:
                continue
            accessor = gltf["accessors"][accessor_index]
            assert accessor["componentType"] == 5126 and accessor["type"] == "VEC2" and "sparse" not in accessor
            view = gltf["bufferViews"][accessor["bufferView"]]
            stride = view.get("byteStride", 8)
            chunk = views[accessor["bufferView"]]
            for i in range(accessor["count"]):
                at = accessor.get("byteOffset", 0) + i * stride + 4
                (v,) = struct.unpack_from("<f", chunk, at)
                struct.pack_into("<f", chunk, at, v / 2)
            if "min" in accessor:
                accessor["min"][1] /= 2
                accessor["max"][1] /= 2
            halved.add(accessor_index)
    # Other meshes must not share that UV (they would be halved too)
    for mesh in gltf["meshes"]:
        for primitive in mesh["primitives"]:
            if primitive.get("material") != mouth:
                assert primitive["attributes"].get("TEXCOORD_0") not in halved, "the mouth UV is shared"

    expressions = gltf["extensions"]["VRMC_vrm"]["expressions"]
    for group in ("preset", "custom"):
        for expression in expressions.get(group, {}).values():
            for bind in expression.get("textureTransformBinds", []):
                if bind["material"] == mouth and "offset" in bind:
                    bind["offset"][1] /= 2

    def lip_bind(name):
        index = ORDER.index(name)
        return {"material": mouth, "scale": [1, 1], "offset": [(index % 8) / 8, 0.5 + (index // 8) / 4]}

    custom = expressions.setdefault("custom", {})
    for name in ORDER:
        custom[f"lip{name}"] = {
            "isBinary": True, "overrideBlink": "none", "overrideLookAt": "none", "overrideMouth": "none",
            "textureTransformBinds": [lip_bind(name)],
        }
    for preset, name in PRESET.items():
        expressions["preset"].setdefault(preset, {"isBinary": False})
        expressions["preset"][preset]["textureTransformBinds"] = [lip_bind(name)]
        expressions["preset"][preset]["isBinary"] = True
    write_glb(target, gltf, views)
    print("wrote", target)


if __name__ == "__main__":
    main(*sys.argv[1:4])
