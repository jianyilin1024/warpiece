"""用本机 ComfyUI（Krea2 Turbo）生成界面背景图。

用法：python tools/ui_preview/gen_ai_bg.py
输出：images/ui/start-bg.png
"""
import json
import time
import os
import urllib.request
import urllib.parse
import urllib.error

API = 'http://127.0.0.1:8188'
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = os.path.join(ROOT, 'images', 'ui', 'start-bg.jpg')

PROMPT = (
    'Top-down view of an ancient war room table, dark walnut wood, large aged parchment map with '
    'mountains, rivers and forests, miniature medieval armies and wooden markers on the map, '
    'brass compass, candles with warm flickering light, quill and ink pot, loose parchment scrolls, '
    'dramatic warm candlelight from the upper left, deep shadows, cinematic lighting, '
    'ultra detailed painterly digital art, game menu background, no text, no letters, no watermark, '
    'no user interface, dark atmospheric, 16:9 wide composition'
)
NEG = (
    'text, letters, words, numbers, logo, watermark, signature, ui, hud, buttons, frame, border, '
    'blurry, low quality, cartoon, flat, oversaturated, deformed, extra objects, modern objects, '
    'people, hands, face'
)


def post(path, payload):
    data = json.dumps(payload).encode('utf-8')
    req = urllib.request.Request(API + path, data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode('utf-8'))


def get(path):
    with urllib.request.urlopen(API + path, timeout=30) as r:
        return json.loads(r.read().decode('utf-8'))


def get_bytes(path):
    with urllib.request.urlopen(API + path, timeout=60) as r:
        return r.read()


def build(seed=771234):
    return {
        '44': {'class_type': 'UNETLoader', 'inputs': {'unet_name': r'Krea2\Krea2-Turbo-HD-V1-int4_convrot.safetensors', 'weight_dtype': 'default'}},
        '45': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': 'qwen3vl_4b_uncensored_int8_convrot.safetensors', 'type': 'krea2', 'device': 'default'}},
        '15': {'class_type': 'VAELoader', 'inputs': {'vae_name': 'Krea2-HD-vae.safetensors'}},
        '11': {'class_type': 'CLIPTextEncode', 'inputs': {'text': PROMPT, 'clip': ['45', 0]}},
        '12': {'class_type': 'CLIPTextEncode', 'inputs': {'text': NEG, 'clip': ['45', 0]}},
        '28': {'class_type': 'EmptyLatentImage', 'inputs': {'width': 1280, 'height': 720, 'batch_size': 1}},
        '19': {'class_type': 'KSampler', 'inputs': {
            'seed': seed, 'steps': 6, 'cfg': 1.0, 'sampler_name': 'euler', 'scheduler': 'simple', 'denoise': 1.0,
            'model': ['44', 0], 'positive': ['11', 0], 'negative': ['12', 0], 'latent_image': ['28', 0],
        }},
        '8': {'class_type': 'VAEDecode', 'inputs': {'samples': ['19', 0], 'vae': ['15', 0]}},
        '9': {'class_type': 'SaveImage', 'inputs': {'filename_prefix': 'ui-bg', 'images': ['8', 0]}},
    }


def main():
    payload = {'prompt': build(), 'client_id': 'warpiece-ui-bg'}
    res = post('/prompt', payload)
    pid = res['prompt_id']
    print('queued', pid, flush=True)
    for _ in range(240):
        time.sleep(5)
        hist = get('/history/' + pid)
        if pid in hist:
            entry = hist[pid]
            status = entry.get('status', {})
            print('status', status.get('status_str'), flush=True)
            if status.get('status_str') == 'success':
                imgs = entry.get('outputs', {}).get('9', {}).get('images', [])
                if not imgs:
                    raise SystemExit('no output images')
                im = imgs[0]
                data = get_bytes('/view?filename=%s&subfolder=%s&type=%s' % (
                    urllib.parse.quote(im['filename']), urllib.parse.quote(im.get('subfolder', '')), im.get('type', 'output')))
                os.makedirs(os.path.dirname(OUT), exist_ok=True)
                tmp = OUT + '.png'
                with open(tmp, 'wb') as f:
                    f.write(data)
                from PIL import Image
                Image.open(tmp).convert('RGB').save(OUT, quality=86, optimize=True, progressive=True)
                os.remove(tmp)
                print('saved', OUT, len(data), flush=True)
                return
            if status.get('status_str') == 'error':
                print(json.dumps(entry, ensure_ascii=False)[:2000], flush=True)
                raise SystemExit('generation error')
    raise SystemExit('timeout')


if __name__ == '__main__':
    main()
