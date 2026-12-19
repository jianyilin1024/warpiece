"""用本机 ComfyUI（Krea2 Turbo）生成开始菜单徽记。输出 images/ui/emblem.png。"""
import json
import time
import os
import urllib.request
import urllib.parse

API = 'http://127.0.0.1:8188'
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = os.path.join(ROOT, 'images', 'ui', 'emblem.jpg')

PROMPT = (
    'Heraldic crest emblem for a medieval fantasy strategy war game, a golden crown above an ornate '
    'shield with crossed sword and spear, deep crimson banner ribbons, gold filigree, dark navy '
    'background, perfectly symmetric, centered, clean detailed game icon, painterly digital art, '
    'rich metal highlights, no text, no letters, no words, no watermark, no frame border'
)
NEG = 'text, letters, words, numbers, typography, watermark, signature, photo, blurry, low quality, extra crowns, asymmetric, cropped, human, face'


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


def build(seed=982451):
    return {
        '44': {'class_type': 'UNETLoader', 'inputs': {'unet_name': r'Krea2\Krea2-Turbo-HD-V1-int4_convrot.safetensors', 'weight_dtype': 'default'}},
        '45': {'class_type': 'CLIPLoader', 'inputs': {'clip_name': 'qwen3vl_4b_uncensored_int8_convrot.safetensors', 'type': 'krea2', 'device': 'default'}},
        '15': {'class_type': 'VAELoader', 'inputs': {'vae_name': 'Krea2-HD-vae.safetensors'}},
        '11': {'class_type': 'CLIPTextEncode', 'inputs': {'text': PROMPT, 'clip': ['45', 0]}},
        '12': {'class_type': 'CLIPTextEncode', 'inputs': {'text': NEG, 'clip': ['45', 0]}},
        '28': {'class_type': 'EmptyLatentImage', 'inputs': {'width': 768, 'height': 768, 'batch_size': 1}},
        '19': {'class_type': 'KSampler', 'inputs': {
            'seed': seed, 'steps': 6, 'cfg': 1.0, 'sampler_name': 'euler', 'scheduler': 'simple', 'denoise': 1.0,
            'model': ['44', 0], 'positive': ['11', 0], 'negative': ['12', 0], 'latent_image': ['28', 0],
        }},
        '8': {'class_type': 'VAEDecode', 'inputs': {'samples': ['19', 0], 'vae': ['15', 0]}},
        '9': {'class_type': 'SaveImage', 'inputs': {'filename_prefix': 'ui-emblem', 'images': ['8', 0]}},
    }


def main():
    pid = post('/prompt', {'prompt': build(), 'client_id': 'warpiece-ui-emblem'})['prompt_id']
    print('queued', pid, flush=True)
    for _ in range(180):
        time.sleep(4)
        hist = get('/history/' + pid)
        if pid not in hist:
            continue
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
            Image.open(tmp).convert('RGB').resize((384, 384), Image.LANCZOS).save(OUT, quality=88, optimize=True)
            os.remove(tmp)
            print('saved', OUT, len(data), flush=True)
            return
        if status.get('status_str') == 'error':
            raise SystemExit('generation error: ' + json.dumps(entry, ensure_ascii=False)[:1500])
    raise SystemExit('timeout')


if __name__ == '__main__':
    main()
