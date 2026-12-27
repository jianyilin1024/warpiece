#!/usr/bin/env python3
"""v3.2.1.3 武器美术回归：弓身/弩臂要描边，只有弦不描边；床弩弩头保留原画自带轮廓。

无头 Node 回归不依赖外部 raw 备份；用当前 PNG 的像素分类 + 文件/弦签名锁定：
  · 弓/弩：浅灰白细弦的像素逐字节保持原样；武器主体存在黑色描边，且每个描边像素都邻接主体（不邻接弦即不会给弦加晕边）。
  · 床弩弩头：全部 27 张持握帧与手工描边的原画字节一致（白弦无额外描边，木架不出现第二轮粗边）。
"""
from pathlib import Path
from hashlib import sha256
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
WEAPON = ROOT / 'images' / 'armor and weapon'
OUTLINE = (10, 11, 16, 255)
RING = [(dx, dy) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dx or dy]

# 弓/弩 11 帧：导出 PNG 哈希 + 弦（中性浅灰白像素）字节序列签名；弦签名来自描边前的原件。
BOW_CROSSBOW = {
    'bow_flash/bow_flash_0.png': ('8ed9a276a13c5fb150f5082fa0f0978f8e6c3792c2dcb98f9ad6125a1d13dbbc', 25, 'f796ed2214368268'),
    'bow_flash/bow_flash_1.png': ('361592fab488e7e259dcddcfa62ece1d3c69258e7b0c0f922562392ea7912b2f', 39, '037abfab7d5e5512'),
    'bow_flash/bow_flash_2.png': ('5afd711d1d284384e3b61e62091fbac417390954cda77ede32e8bb61320f0615', 35, '13961da0e5dd70f1'),
    'bow_flash/bow_flash_3.png': ('8dd2423102ec5785b8b5e0086140d510cafc314e4df627b9537d967a5ed10a39', 37, 'b02b06129b3e7e99'),
    'bow_flash/bow_flash_4.png': ('a6d6442278f5489a474944572e2e1b27ef681592d21909eecb69ab4f8d060d86', 37, '51e3d106f9748897'),
    'crossbow_flash/crossbow_1.png': ('e2938c022003bf5b772242072a3a5ded91cbc913df596f424a46b42de111f284', 25, 'cd1ca80133dc42c2'),
    'crossbow_flash/crossbow_2.png': ('d4f5532a2e6f216f2c3291dcd898431a294dc330c6e7d052ee4b5f146a887101', 25, 'cd1ca80133dc42c2'),
    'crossbow_flash/crossbow_3.png': ('e30fed8eaf38a89f6f8d46db6fd1f5b8243c1fd378f6369f7a9595c53f52e109', 25, 'cd1ca80133dc42c2'),
    'crossbow_flash/crossbow_4.png': ('4718af56c0d9d345db98a75f41b709127c84b28b46df81d0f6488b05b9c85eec', 25, 'cd1ca80133dc42c2'),
    'crossbow_flash/crossbow_5.png': ('e36ab104d5c029139e41d22764e046c69060cd72d721595a8548782d0d784626', 24, '056c377c908c8822'),
    'crossbow_flash/crossbow_6.png': ('32a2bfca0ee3eb0c04762254301a69701ddd03f447190b912a008e07967b1510', 27, '7de57b61a4fe5bd7'),
}

BALLISTA = {
    'ballista_crossbow.png': 'a2b81c77e4886c11a43e956add7b6ce83b24681d8b7b40f7e44e3be229efde4e',
    'ballista_crossbow_-1.png': '17411594e38091e21d89b2bdbb441de02fbd0861738b29d2ef6e0aeef2b72bd5',
    'ballista_crossbow_-2.png': 'ab703e45d0c448febafc7ffba39aa784290e240d9c6ddd159035c9ba77d81f64',
    'ballista_crossbow_-3.png': '05868f417166458e7dfe650081b55f888a3cfc69d71165276170cfd303d88e46',
    'ballista_crossbow_-4.png': 'b46143c164d2c52c1cdbb279fe94771d6324680d00351bbae782e92e4b937040',
    'ballista_crossbow_f1.png': 'df49df7bdf18a580f7f4ed00013df67bbd4c45b6d8b0516563ec87c5257f2815',
    'ballista_crossbow_f10.png': 'd9c8895b716edc529b2c8ac432243324af9f385630578de65effaa12eac63c86',
    'ballista_crossbow_f11.png': 'a154eed4d38497b13fc6f4cf167c4b93007061e7049fdd6fd0762e3099e6052a',
    'ballista_crossbow_f12.png': '750d1365bfb9aca660deeaae3fb96b7c42677604674b549eaae245a83848ed84',
    'ballista_crossbow_f13.png': 'ae0427b50900a1620df89bda80ad126deff5d074df0769f9ca22e097ed13bd5c',
    'ballista_crossbow_f14.png': 'fafe1df92367df6a9385d6b6415ade3a9cdebdf42036d7fbc94fb18f29b8d984',
    'ballista_crossbow_f15.png': 'ef7262b73eb6dc4b7916eaed6f1ad2af3a58bb8a3a0b4e99654168f6ca957250',
    'ballista_crossbow_f16.png': 'b9c9e0054ff26701e27c4da58506b841d53ec2c829b9792043e3fa5d6954367d',
    'ballista_crossbow_f17.png': '5dd1526229ba23b9e5efe330f98cafdad6d9ce95a9ab4ebdf6ff75bc216efbca',
    'ballista_crossbow_f18.png': '370fae6d524e62ce3c1cf3643b66efffa3ea5d7ce4bf310e91c6633d16bdd1c2',
    'ballista_crossbow_f19.png': 'cce1327fade01f3e8784c9c1ed648bebd43260c214461dceb02434a43aaf53ae',
    'ballista_crossbow_f2.png': '0cd5e30a2e685635a3579a532ff0eb3506cadc2e3b4f876fd445d9d9d1cd80c8',
    'ballista_crossbow_f20.png': 'b2f4260589caf2f965866b839d0abc6f9cb128f5eb8e7918426ef74f4102adf9',
    'ballista_crossbow_f21.png': '5ae45183f4d151755b280ca37900e5eb5cc994ca23cc53c8a4d2e73c15b3538d',
    'ballista_crossbow_f3.png': '83f113e6f48f960b53d95e1d179acfc8fb6f15c50a6694c03fbba431fcf0db43',
    'ballista_crossbow_f4.png': '4eb7432810f3afe4febbed6f0afa454abc2396aa5afded91d16482bcb5ef6441',
    'ballista_crossbow_f5.png': '159303629b508329c7d5c045ce7d8f67355f83bd06718239def84099e2903c0d',
    'ballista_crossbow_f6.png': 'd5855addc37d5dfd285880afb13050bb6adce0d467a40b1e91620ed4b3e95bbf',
    'ballista_crossbow_f7.png': '185e1559f9a5c70d15990fcf7d199ce165200e8d21e0cb1813173963f3c63b91',
    'ballista_crossbow_f8.png': '46a6b509b28b90c788d43519e8c37cd185efec2341b7e148eeb1ac3f8d731fad',
    'ballista_crossbow_f9.png': 'be6581657075c1fe08d5ee55aee16e9a0bbc2aabc2c333a2eb79e51cd30743e1',
    'ballista_crossbow_final.png': 'b441ccd65c66e0bbeac4caf8cee0f12b2222de07fd43bb95f7232e5a6c04d61b',
}


def is_string(px):
    r, g, b, a = px
    return a > 0 and max(r, g, b) - min(r, g, b) <= 12 and min(r, g, b) >= 150


def run():
    failures = []
    checked = 0
    total_outline = 0
    for rel, (expected_hash, expected_str_n, expected_sig) in BOW_CROSSBOW.items():
        path = WEAPON / rel
        actual_hash = sha256(path.read_bytes()).hexdigest()
        if actual_hash != expected_hash:
            failures.append(f'{rel}: PNG hash changed {actual_hash[:12]}')
        im = Image.open(path).convert('RGBA')
        w, h = im.size
        px = im.load()
        strings = [(x, y) for y in range(h) for x in range(w) if is_string(px[x, y])]
        sig = b''.join(bytes(px[x, y]) for x, y in strings)
        if len(strings) != expected_str_n or sha256(sig).hexdigest()[:16] != expected_sig:
            failures.append(f'{rel}: string pixels/signature drifted n={len(strings)}')
        outline = [(x, y) for y in range(h) for x in range(w) if px[x, y] == OUTLINE]
        total_outline += len(outline)
        if not outline:
            failures.append(f'{rel}: weapon body has no outline')
        body = {(x, y) for y in range(h) for x in range(w) if px[x, y][3] > 0 and px[x, y] != OUTLINE}
        for x, y in outline:
            if not any((x + dx, y + dy) in body for dx, dy in RING):
                failures.append(f'{rel}: outline at {x},{y} is not adjacent to body (string halo?)')
                break
        checked += 1
    if checked != 11:
        failures.append(f'bow/crossbow count {checked} != 11')

    for name, expected in BALLISTA.items():
        p = ROOT / 'images' / 'ballista' / name
        actual = sha256(p.read_bytes()).hexdigest() if p.exists() else 'missing'
        if actual != expected:
            failures.append(f'{name}: ballista head no longer raw-authored outline/string ({actual[:12]})')
    if len(BALLISTA) != 27:
        failures.append(f'ballista manifest {len(BALLISTA)} != 27')

    if failures:
        print('WEAPON ART FAIL:', '; '.join(failures[:8]))
        raise SystemExit(1)
    print(f'WEAPON ART OK: 11 bow/crossbow frames body-outlined ({total_outline} body-adjacent outline pixels), string pixel signatures unchanged; 27 ballista head frames raw-preserved (no string halo).')


if __name__ == '__main__':
    run()
