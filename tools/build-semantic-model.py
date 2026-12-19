"""从固定的上游快照生成离线中英文词表。典型构建直接使用仓库里的 bin，无需 Python 或下载。"""
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

import numpy as np

# https://huggingface.co/minishlab/potion-multilingual-128M/tree/73908c3438cf03b6a01bcb9611d62b23d0726f08
def checked(name, sha):
    path = Path(sys.argv[1]) / name
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    if digest.hexdigest() != sha:
        raise ValueError(f"源文件版本不符 {name}")
    return path


tokens = checked("tokenizer.json", "19f1909063da3cfe3bd83a782381f040dccea475f4816de11116444a73e1b6a1")
weights = checked("model.safetensors", "14b5eb39cb4ce5666da8ad1f3dc6be4346e9b2d601c073302fa0a31bf7943397")
words = json.loads(tokens.read_text(encoding="utf8"))["model"]["vocab"]
with weights.open("rb") as source:
    start = 8 + int.from_bytes(source.read(8), "little")
matrix = np.memmap(weights, mode="r", offset=start, dtype="<f4", shape=(len(words), 256))
# 保留汉字、常见中文词与小写拉丁字母词片。词首 ▁ 与词内片段分别编码。
keep = [i for i, (s, _) in enumerate(words)
        if re.fullmatch("[一-鿿]+", s) or (i < 300000 and re.fullmatch("▁?[a-z]+", s))]
header = json.dumps([words[i][0] for i in keep], ensure_ascii=False, separators=(",", ":")).encode()
dest = Path(__file__).resolve().parents[1] / "src/semantic/potion-zh-en.bin"
with dest.open("wb") as out:
    out.write(b"MCV1")
    out.write(struct.pack("<I", len(header)))
    out.write(header)
    for j in range(0, len(keep), 4096):
        rows = matrix[keep[j:j+4096]]
        # 每行一个缩放因子，保留模型对常见词的低权重，两个有符号四位值打包进一个字节。
        scale = np.max(np.abs(rows), axis=1, keepdims=True) / 7
        q = np.rint(rows / np.maximum(scale, 1e-12)).astype(np.int8) + 7
        packed = (q[:, 0::2] | (q[:, 1::2] << 4)).astype("u1")
        out.write(np.concatenate([scale.astype("<f4").view("u1"), packed], axis=1).tobytes())
print(len(keep), dest.stat().st_size, hashlib.sha256(dest.read_bytes()).hexdigest())
