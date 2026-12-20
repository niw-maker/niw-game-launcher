# Treino da rede neural de aumento 2x do Niw Escala (para placas sem a IA da NVIDIA: AMD, Intel antigas).
# Rede pequena para tempo real: convoluções 3x3 com ReLU, saída de 12 canais reorganizada em 2x2 pixels
# (pixel shuffle) e somada ao aumento bilinear (a rede só aprende a correção).
#
# Dados: imagens de jogos (artes da Steam). Para cada imagem grande, a versão pequena é feita de dois jeitos
# (média de área, como um jogo com antisserrilhado, e sem filtro, como um jogo serrilhado).
#
# Uso: python treina.py <pasta das imagens> <saida> [--canais 16 --camadas 3 --passos 30000]
# Saída: <saida>.pt (pesos), <saida>.h (pesos em C para o shader) e o relatório de qualidade (PSNR).
import argparse, glob, math, os, random, sys
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('imagens'); ap.add_argument('saida')
ap.add_argument('--canais', type=int, default=16); ap.add_argument('--camadas', type=int, default=3)
ap.add_argument('--passos', type=int, default=30000); ap.add_argument('--lote', type=int, default=64)
ap.add_argument('--recorte', type=int, default=96); ap.add_argument('--validacao', type=int, default=40)
a = ap.parse_args()
torch.manual_seed(1); random.seed(1); np.random.seed(1)
dev = 'cuda' if torch.cuda.is_available() else 'cpu'

class Rede(nn.Module):
    def __init__(s, c, n):
        super().__init__()
        s.ent = nn.Conv2d(3, c, 3, padding=1)
        s.meio = nn.ModuleList([nn.Conv2d(c, c, 3, padding=1) for _ in range(n)])
        s.sai = nn.Conv2d(c, 12, 3, padding=1)
    def forward(s, x):
        y = F.relu(s.ent(x))
        for m in s.meio: y = F.relu(m(y))
        return F.pixel_shuffle(s.sai(y), 2) + F.interpolate(x, scale_factor=2, mode='bilinear', align_corners=False)

def carrega(arq):
    im = Image.open(arq).convert('RGB')
    w, h = im.size
    if w > 1920: im = im.resize((1920, round(h * 1920 / w)), Image.LANCZOS) # 4K vira 1080p (o alvo do upscale)
    w, h = im.size
    return np.asarray(im.crop((0, 0, w & ~1, h & ~1)), dtype=np.float32) / 255.0

def reduz(hr, serrilhado):
    # hr: tensor 1x3xHxW -> metade
    if serrilhado: return hr[:, :, ::2, ::2].contiguous()                 # um pixel a cada dois (sem filtro)
    return F.avg_pool2d(hr, 2)                                            # média de área

arqs = sorted(glob.glob(os.path.join(a.imagens, '**', '*.jpg'), recursive=True) + glob.glob(os.path.join(a.imagens, '**', '*.png'), recursive=True))
random.shuffle(arqs)
val, tre = arqs[:a.validacao], arqs[a.validacao:]
print(f'imagens: {len(tre)} para treino, {len(val)} para medir', flush=True)
imgs = [torch.from_numpy(carrega(f)).permute(2, 0, 1) for f in tre]

def lote():
    hrs = []
    r = a.recorte * 2
    for _ in range(a.lote):
        im = imgs[random.randrange(len(imgs))]
        _, h, w = im.shape
        y = random.randrange(0, h - r + 1) & ~1; x = random.randrange(0, w - r + 1) & ~1
        p = im[:, y:y + r, x:x + r]
        if random.random() < 0.5: p = p.flip(2)
        hrs.append(p)
    hr = torch.stack(hrs).to(dev)
    serr = torch.rand(a.lote, device=dev) < 0.5
    lr = torch.where(serr[:, None, None, None], hr[:, :, ::2, ::2], F.avg_pool2d(hr, 2))
    return lr, hr

rede = Rede(a.canais, a.camadas).to(dev)
opt = torch.optim.Adam(rede.parameters(), lr=1e-3)
sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, a.passos)
for i in range(1, a.passos + 1):
    lr, hr = lote()
    perda = F.l1_loss(rede(lr), hr)
    opt.zero_grad(); perda.backward(); opt.step(); sched.step()
    if i % 2000 == 0: print(f'passo {i}: perda {perda.item():.5f}', flush=True)

def psnr(x, y): return 10 * math.log10(1.0 / max(F.mse_loss(x.clamp(0, 1), y).item(), 1e-8)) # imagem lisa: erro zero
torch.save(rede.state_dict(), a.saida + ".pt") # pesos salvos antes de medir
rede.eval()
res = {'bilinear': [[], []], 'rede': [[], []]}
with torch.no_grad():
    for f in val:
        hr = torch.from_numpy(carrega(f)).permute(2, 0, 1)[None].to(dev)
        for k, serr in enumerate((False, True)):
            lr = reduz(hr, serr)
            res['bilinear'][k].append(psnr(F.interpolate(lr, scale_factor=2, mode='bilinear', align_corners=False), hr))
            res['rede'][k].append(psnr(rede(lr), hr))
for nome, (suave, serr) in res.items():
    print(f'{nome:9s} PSNR médio: suave {np.mean(suave):.2f} dB, serrilhado {np.mean(serr):.2f} dB', flush=True)
nparam = sum(p.numel() for p in rede.parameters())
print(f'parâmetros: {nparam}', flush=True)

torch.save(rede.state_dict(), a.saida + '.pt')
# pesos para o shader: por camada, [saída][entrada][ky][kx] e o viés
with open(a.saida + '.h', 'w', encoding='utf-8') as o:
    o.write(f'// Pesos da rede de aumento 2x do Niw Escala (gerado por rede/treina.py; não editar à mão)\n')
    o.write(f'// canais={a.canais} camadas do meio={a.camadas} parâmetros={nparam}\n')
    camadas = [rede.ent] + list(rede.meio) + [rede.sai]
    for k, c in enumerate(camadas):
        w = c.weight.detach().cpu().numpy().astype(np.float32).ravel(); b = c.bias.detach().cpu().numpy().astype(np.float32)
        o.write(f'static const float REDE_P{k}[] = {{' + ','.join(f'{v:.8g}f' for v in w) + '};\n')
        o.write(f'static const float REDE_B{k}[] = {{' + ','.join(f'{v:.8g}f' for v in b) + '};\n')
    o.write(f'#define REDE_CANAIS {a.canais}\n#define REDE_CAMADAS {len(camadas)}\n')
print('salvo', a.saida, flush=True)
