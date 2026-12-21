// Teste de qualidade da geração de quadros do Niw Escala (quadros.h), sem janela nem jogo: cria na placa pares de
// quadros sintéticos com movimento conhecido (a partir de uma cena procedural com detalhe) e compara o quadro
// criado com a resposta certa (a cena na metade do movimento), e também com a simples mistura (a+b)/2.
// Uso: niwescala-teste-quadros.exe <pasta de saída> [--placa N] [--lambda x] [--erro baixo,alto] [--troca baixo,alto]
//      niwescala-teste-quadros.exe --cena <arquivo.png> <largura> <altura>   (só grava a cena, para o teste_jogo)
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <wincodec.h>
#include <cstdio>
#include <cstdarg>
#include <cmath>
#include <string>
#include <vector>
#include <algorithm>
#include <winrt/base.h>
#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "windowsapp.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "user32.lib")

static void logf_(const char *fmt, ...) { va_list a; va_start(a, fmt); vprintf(fmt, a); va_end(a); printf("\n"); }
#include "quadros.h"

// ---------------------------------------------------------------- cena procedural (contínua: qualquer deslocamento é exato)
static float hash2(int x, int y, int s) {
    unsigned h = (unsigned)x * 374761393u + (unsigned)y * 668265263u + (unsigned)s * 2246822519u;
    h = (h ^ (h >> 13)) * 1274126177u; h ^= h >> 16;
    return (h & 0xFFFFFF) / 16777216.f;
}
static float suave(float t) { return t * t * (3 - 2 * t); }
static float ruido(float x, float y, int s) {
    int xi = (int)floorf(x), yi = (int)floorf(y); float fx = suave(x - xi), fy = suave(y - yi);
    float a = hash2(xi, yi, s), b = hash2(xi + 1, yi, s), c = hash2(xi, yi + 1, s), d = hash2(xi + 1, yi + 1, s);
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}
static float degrau(float e0, float e1, float x) { float t = std::min(1.f, std::max(0.f, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }
// cor (0..1) do ponto (x,y) do mundo; s = semente (cena diferente)
static void cena(float x, float y, int s, float *rgb) {
    float n1 = ruido(x / 9, y / 9, s), n2 = ruido(x / 23, y / 23, s + 1), n3 = ruido(x / 61, y / 61, s + 2), n4 = ruido(x / 170, y / 170, s + 3);
    float base = 0.5f * n4 + 0.3f * n3 + 0.15f * n2 + 0.1f * n1;
    rgb[0] = 0.25f + 0.6f * base + 0.15f * sinf(x / 140 + s);
    rgb[1] = 0.2f + 0.5f * ruido(x / 50 + 40, y / 50, s + 9) + 0.2f * n2;
    rgb[2] = 0.3f + 0.5f * (1 - base) + 0.1f * n1;
    // listras diagonais numa faixa
    float faixa = degrau(0.4f, 0.6f, ruido(x / 300, y / 300, s + 5));
    float lis = degrau(0.3f, 0.7f, 0.5f + 0.5f * sinf((x + 0.7f * y) / 5.5f));
    for (int k = 0; k < 3; k++) rgb[k] = rgb[k] * (1 - faixa * 0.5f * lis);
    // círculos e retângulos em células de 130 px
    int cx = (int)floorf(x / 130), cy = (int)floorf(y / 130);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        int gx = cx + i, gy = cy + j; float h = hash2(gx, gy, s + 11);
        if (h < 0.35f) continue;
        float px = (gx + 0.2f + 0.6f * hash2(gx, gy, s + 12)) * 130, py = (gy + 0.2f + 0.6f * hash2(gx, gy, s + 13)) * 130, r = 12 + 30 * hash2(gx, gy, s + 14);
        float cor[3] = { hash2(gx, gy, s + 15), hash2(gx, gy, s + 16), hash2(gx, gy, s + 17) };
        float dx = x - px, dy = y - py, cobertura;
        if (h < 0.7f) cobertura = 1 - degrau(r - 0.8f, r + 0.8f, sqrtf(dx * dx + dy * dy));
        else cobertura = (1 - degrau(r - 0.8f, r + 0.8f, fabsf(dx))) * (1 - degrau(r * 0.7f - 0.8f, r * 0.7f + 0.8f, fabsf(dy)));
        float tex = 0.8f + 0.2f * ruido(x / 4, y / 4, s + 18); // detalhe fino dentro da forma
        for (int k = 0; k < 3; k++) rgb[k] = rgb[k] * (1 - cobertura) + cor[k] * tex * cobertura;
    }
    for (int k = 0; k < 3; k++) rgb[k] = std::min(1.f, std::max(0.f, rgb[k]));
}

typedef std::vector<BYTE> Img; // BGRA
static const UINT LARG = 1280, ALT = 720;
static void poe(Img &im, UINT w, UINT x, UINT y, const float *rgb) {
    BYTE *p = &im[((size_t)y * w + x) * 4];
    p[0] = (BYTE)(rgb[2] * 255 + 0.5f); p[1] = (BYTE)(rgb[1] * 255 + 0.5f); p[2] = (BYTE)(rgb[0] * 255 + 0.5f); p[3] = 255;
}
// cena inteira deslocada: o pixel (x,y) mostra o mundo em (x+ox, y+oy)
static Img imagemCena(UINT w, UINT h, float ox, float oy, int semente) {
    Img im((size_t)w * h * 4);
    for (UINT y = 0; y < h; y++) for (UINT x = 0; x < w; x++) { float c[3]; cena(x + ox, y + oy, semente, c); poe(im, w, x, y, c); }
    return im;
}
// fundo parado + objeto 200x200 com textura própria com o canto em (ox, oy)
static Img imagemObjeto(UINT w, UINT h, float ox, float oy) {
    Img im((size_t)w * h * 4);
    for (UINT y = 0; y < h; y++) for (UINT x = 0; x < w; x++) {
        float c[3];
        if (x >= ox && x < ox + 200 && y >= oy && y < oy + 200) cena(x - ox + 3000, y - oy + 3000, 77, c); else cena((float)x, (float)y, 1, c);
        poe(im, w, x, y, c);
    }
    return im;
}

// ---------------------------------------------------------------- arquivos e medidas
static void salvaPng(const std::wstring &arq, const Img &im, UINT w, UINT h) {
    winrt::com_ptr<IWICImagingFactory> f; winrt::com_ptr<IWICStream> s; winrt::com_ptr<IWICBitmapEncoder> e; winrt::com_ptr<IWICBitmapFrameEncode> q;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(f.put()));
    f->CreateStream(s.put()); s->InitializeFromFilename(arq.c_str(), GENERIC_WRITE);
    f->CreateEncoder(GUID_ContainerFormatPng, nullptr, e.put()); e->Initialize(s.get(), WICBitmapEncoderNoCache);
    e->CreateNewFrame(q.put(), nullptr); q->Initialize(nullptr); q->SetSize(w, h);
    WICPixelFormatGUID fmt = GUID_WICPixelFormat32bppBGRA; q->SetPixelFormat(&fmt);
    q->WritePixels(h, w * 4, (UINT)im.size(), (BYTE *)im.data()); q->Commit(); e->Commit();
}
static const int MARGEM = 64; // bordas ficam de fora da medida (a imagem que entra pelo canto não existe nos dois quadros)
static double psnr(const Img &a, const Img &b, UINT w, UINT h, int *maxDif = nullptr) {
    double soma = 0; long n = 0; int md = 0;
    for (UINT y = MARGEM; y < h - MARGEM; y++) for (UINT x = MARGEM; x < w - MARGEM; x++) for (int k = 0; k < 3; k++) {
        int d = (int)a[((size_t)y * w + x) * 4 + k] - (int)b[((size_t)y * w + x) * 4 + k]; soma += (double)d * d; n++; md = std::max(md, std::abs(d));
    }
    if (maxDif) *maxDif = md;
    double mse = soma / n; return mse < 1e-9 ? 99.0 : 10 * log10(255.0 * 255.0 / mse);
}
// % de pixels (imagem toda) com algum canal errado em mais de 48 de 255
static double pct48(const Img &a, const Img &b) {
    size_t n = a.size() / 4, ruins = 0;
    for (size_t i = 0; i < n; i++) for (int k = 0; k < 3; k++) if (std::abs((int)a[i * 4 + k] - (int)b[i * 4 + k]) > 48) { ruins++; break; }
    return 100.0 * ruins / n;
}
// PSNR só da faixa de 48 px junto às bordas
static double psnrBorda(const Img &a, const Img &b, UINT w, UINT h) {
    double soma = 0; long n = 0;
    for (UINT y = 0; y < h; y++) for (UINT x = 0; x < w; x++) {
        if (x >= 48 && x < w - 48 && y >= 48 && y < h - 48) continue;
        for (int k = 0; k < 3; k++) { int d = (int)a[((size_t)y * w + x) * 4 + k] - (int)b[((size_t)y * w + x) * 4 + k]; soma += (double)d * d; n++; }
    }
    double mse = soma / n; return mse < 1e-9 ? 99.0 : 10 * log10(255.0 * 255.0 / mse);
}
static Img mistura(const Img &a, const Img &b) { Img r(a.size()); for (size_t i = 0; i < a.size(); i++) r[i] = (BYTE)(((int)a[i] + (int)b[i] + 1) / 2); return r; }
static Img diferenca(const Img &a, const Img &b) { // |a-b| x4, para olhar onde errou
    Img r(a.size()); for (size_t i = 0; i < a.size(); i++) r[i] = i % 4 == 3 ? 255 : (BYTE)std::min(255, 4 * std::abs((int)a[i] - (int)b[i])); return r;
}

int wmain(int argc, wchar_t **argv) {
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (argc >= 5 && !wcscmp(argv[1], L"--cena")) {
        UINT w = _wtoi(argv[3]), h = _wtoi(argv[4]); salvaPng(argv[2], imagemCena(w, h, 0, 0, 1), w, h); return 0;
    }
    if (argc < 2) { printf("uso: niwescala-teste-quadros <pasta de saída> [--placa N] [--lambda x] [--erro a,b] [--troca a,b]\n"); return 1; }
    std::wstring pasta = argv[1]; int placaN = -1; ParQuadros par;
    for (int i = 2; i < argc; i++) {
        std::wstring a = argv[i]; const wchar_t *v = i + 1 < argc ? argv[i + 1] : L"";
        if (a == L"--placa") { placaN = _wtoi(v); i++; }
        else if (a == L"--lambda") { par.lambda = (float)_wtof(v); i++; }
        else if (a == L"--erro") { swscanf_s(v, L"%f,%f", &par.erroBaixo, &par.erroAlto); i++; }
        else if (a == L"--troca") { swscanf_s(v, L"%f,%f", &par.trocaBaixo, &par.trocaAlto); i++; }
    }
    CreateDirectoryW(pasta.c_str(), nullptr);
    winrt::com_ptr<IDXGIFactory1> fab; CreateDXGIFactory1(IID_PPV_ARGS(fab.put()));
    winrt::com_ptr<IDXGIAdapter1> placa;
    if (placaN >= 0) fab->EnumAdapters1(placaN, placa.put());
    winrt::com_ptr<ID3D11Device> dev; winrt::com_ptr<ID3D11DeviceContext> ctx;
    if (FAILED(D3D11CreateDevice(placa.get(), placa ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, dev.put(), nullptr, ctx.put()))) { printf("sem Direct3D 11\n"); return 3; }
    { winrt::com_ptr<IDXGIDevice> d = dev.as<IDXGIDevice>(); winrt::com_ptr<IDXGIAdapter> a; d->GetAdapter(a.put()); DXGI_ADAPTER_DESC ad; a->GetDesc(&ad); printf("placa: %ls\n", ad.Description); }
    Quadros q; q.par = par;
    if (!preparaQuadros(dev.get(), q) || !tamanhoQuadros(dev.get(), q, LARG, ALT)) { printf("quadros não preparado\n"); return 4; }
    printf("níveis: %d (", q.niv); for (int k = 0; k < q.niv; k++) printf("%ux%u%s", q.nw[k], q.nh[k], k + 1 < q.niv ? " " : ""); printf(")\n");
    printf("parâmetros: lambda %.4f, erro %.3f-%.3f, troca de cena %.3f-%.3f\n", par.lambda, par.erroBaixo, par.erroAlto, par.trocaBaixo, par.trocaAlto);

    D3D11_TEXTURE2D_DESC td = {}; td.Width = LARG; td.Height = ALT; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_B8G8R8A8_UNORM; td.SampleDesc.Count = 1;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    winrt::com_ptr<ID3D11Texture2D> tex[4], texS; winrt::com_ptr<ID3D11ShaderResourceView> srv[4]; winrt::com_ptr<ID3D11RenderTargetView> rtv;
    for (int i = 0; i < 4; i++) { dev->CreateTexture2D(&td, nullptr, tex[i].put()); dev->CreateShaderResourceView(tex[i].get(), nullptr, srv[i].put()); }
    dev->CreateTexture2D(&td, nullptr, texS.put()); dev->CreateRenderTargetView(texS.get(), nullptr, rtv.put());
    D3D11_TEXTURE2D_DESC ts = td; ts.BindFlags = 0; ts.Usage = D3D11_USAGE_STAGING; ts.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    winrt::com_ptr<ID3D11Texture2D> leitura; dev->CreateTexture2D(&ts, nullptr, leitura.put());
    D3D11_QUERY_DESC qd = { D3D11_QUERY_TIMESTAMP_DISJOINT, 0 }; winrt::com_ptr<ID3D11Query> qDj, qA, qB; dev->CreateQuery(&qd, qDj.put());
    qd.Query = D3D11_QUERY_TIMESTAMP; dev->CreateQuery(&qd, qA.put()); dev->CreateQuery(&qd, qB.put());

    // seq = quadros reais em sequência (2 = um par; 4 = três pares seguidos, para o candidato temporal valer);
    // a conferência é sempre do último par: certa = a cena na metade do movimento dele
    struct Caso { const char *nome; std::vector<Img> seq; Img certa; bool troca; };
    std::vector<Caso> casos;
    casos.push_back({ "1 panoramica 12+6 px", { imagemCena(LARG, ALT, 0, 0, 1), imagemCena(LARG, ALT, 12, 6, 1) }, imagemCena(LARG, ALT, 6, 3, 1), false });
    casos.push_back({ "2 objeto 200x200 andando 24 px", { imagemObjeto(LARG, ALT, 300, 250), imagemObjeto(LARG, ALT, 324, 250) }, imagemObjeto(LARG, ALT, 312, 250), false });
    casos.push_back({ "3 panoramica rapida 40 px", { imagemCena(LARG, ALT, 0, 0, 1), imagemCena(LARG, ALT, 40, 0, 1) }, imagemCena(LARG, ALT, 20, 0, 1), false });
    casos.push_back({ "4 troca de cena", { imagemCena(LARG, ALT, 0, 0, 1), imagemCena(LARG, ALT, 0, 0, 9) }, imagemCena(LARG, ALT, 0, 0, 9), true });
    casos.push_back({ "5 panoramica 40 px, 3o par", { imagemCena(LARG, ALT, 0, 0, 1), imagemCena(LARG, ALT, 40, 0, 1), imagemCena(LARG, ALT, 80, 0, 1), imagemCena(LARG, ALT, 120, 0, 1) }, imagemCena(LARG, ALT, 100, 0, 1), false });
    printf("\n%-32s %9s %9s %7s %7s %10s %10s %6s\n", "caso", "interp", "mistura", "ganho", ">48", "borda48", "borda mist", "ms");
    bool tudoOk = true; int numero = 0;
    for (auto &c : casos) {
        numero++;
        dev->GetImmediateContext(ctx.put());
        const int np = (int)c.seq.size() - 1;
        const Img &imA = c.seq[np - 1], &imB = c.seq[np];
        for (int i = 0; i <= np; i++) ctx->UpdateSubresource(tex[i].get(), 0, nullptr, c.seq[i].data(), LARG * 4, 0);
        double msTot = 0; int nMs = 0;
        for (int rep = 0; rep < 31; rep++) {
            resetaTemporalQ(ctx.get(), q);                       // cada repetição recomeça sem par anterior
            piramideQuadros(ctx.get(), q, 0, srv[0].get());
            for (int p = 0; p < np; p++) {
                int sa = p % 2, sb = (p + 1) % 2; bool ultimo = p == np - 1;
                if (ultimo) { ctx->Begin(qDj.get()); ctx->End(qA.get()); }
                piramideQuadros(ctx.get(), q, sb, srv[p + 1].get()); // na vida real: uma pirâmide nova por quadro real
                geraQuadro(ctx.get(), q, sa, sb, srv[p].get(), srv[p + 1].get(), rtv.get());
                if (ultimo) { ctx->End(qB.get()); ctx->End(qDj.get()); }
            }
            D3D11_QUERY_DATA_TIMESTAMP_DISJOINT dj; UINT64 t0 = 0, t1 = 0;
            while (ctx->GetData(qDj.get(), &dj, sizeof dj, 0) != S_OK) Sleep(0);
            ctx->GetData(qA.get(), &t0, sizeof t0, 0); ctx->GetData(qB.get(), &t1, sizeof t1, 0);
            if (rep > 0 && !dj.Disjoint) { msTot += (double)(t1 - t0) * 1000.0 / dj.Frequency; nMs++; } // a primeira rodada é aquecimento
        }
        { // custo médio do campo (o que decide a troca de cena)
            D3D11_TEXTURE2D_DESC tc = {}; tc.Width = 1; tc.Height = 1; tc.MipLevels = 1; tc.ArraySize = 1; tc.Format = DXGI_FORMAT_R32_FLOAT; tc.SampleDesc.Count = 1;
            tc.Usage = D3D11_USAGE_STAGING; tc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            winrt::com_ptr<ID3D11Texture2D> lc; dev->CreateTexture2D(&tc, nullptr, lc.put()); ctx->CopyResource(lc.get(), q.custo.t.get());
            D3D11_MAPPED_SUBRESOURCE mc; ctx->Map(lc.get(), 0, D3D11_MAP_READ, 0, &mc); printf("   [custo médio do campo: %.4f]\n", *(float *)mc.pData); ctx->Unmap(lc.get(), 0);
        }
        ctx->CopyResource(leitura.get(), texS.get());
        D3D11_MAPPED_SUBRESOURCE m; ctx->Map(leitura.get(), 0, D3D11_MAP_READ, 0, &m);
        Img saida(LARG * ALT * 4); for (UINT y = 0; y < ALT; y++) memcpy(&saida[(size_t)y * LARG * 4], (BYTE *)m.pData + y * m.RowPitch, LARG * 4);
        ctx->Unmap(leitura.get(), 0);
        Img mix = mistura(imA, imB);
        double pi = psnr(saida, c.certa, LARG, ALT), pm = psnr(mix, c.certa, LARG, ALT), ms = nMs ? msTot / nMs : 0;
        double p48 = pct48(saida, c.certa), pb48 = psnrBorda(saida, c.certa, LARG, ALT), pbm = psnrBorda(mix, c.certa, LARG, ALT);
        printf("%-32s %6.2f dB %6.2f dB %5.2f %6.2f%% %7.2f dB %7.2f dB %6.2f\n", c.nome, pi, pm, pi - pm, p48, pb48, pbm, ms);
        if (numero == 2) { // onde está o erro: faixas à volta do objeto (meio: x de 312 a 512)
            struct { const char *n; UINT x0, x1, y0, y1; } fx[] = { { "esquerda (fundo descoberto)", 290, 312, 250, 450 }, { "dentro do objeto", 312, 512, 250, 450 }, { "direita (fundo coberto)", 512, 534, 250, 450 }, { "topo/base", 290, 534, 230, 250 } };
            for (auto &z : fx) { double s2 = 0, sm = 0; long n2 = 0; for (UINT y = z.y0; y < z.y1; y++) for (UINT x = z.x0; x < z.x1; x++) for (int k = 0; k < 3; k++) { size_t i = ((size_t)y * LARG + x) * 4 + k; double d1 = (double)saida[i] - c.certa[i], d2 = (double)mix[i] - c.certa[i]; s2 += d1 * d1; sm += d2 * d2; n2++; }
                printf("   erro quadratico medio %-30s interpolada %8.1f  mistura %8.1f\n", z.n, s2 / n2, sm / n2); }
        }
        if (c.troca) {
            int md = 0; double pb = psnr(saida, imB, LARG, ALT, &md);
            printf("   troca de cena: saida x quadro B = %.2f dB (diferença máxima %d de 255); repetir B daria 99 dB; mistura x B = %.2f dB\n", pb, md, psnr(mix, imB, LARG, ALT));
            if (md > 3) tudoOk = false;
        } else {
            double meta = numero == 1 ? 30.0 : numero == 2 ? 41.0 : numero == 3 || numero == 5 ? 32.0 : 0.0;
            if (pi < pm + 6.0 || pi < meta) tudoOk = false;
            if ((numero == 3 || numero == 5) && p48 >= 1.0) tudoOk = false;
        }
        wchar_t base[MAX_PATH]; swprintf_s(base, L"%ls\\caso%d", pasta.c_str(), numero);
        salvaPng(std::wstring(base) + L"_A.png", imA, LARG, ALT); salvaPng(std::wstring(base) + L"_B.png", imB, LARG, ALT);
        salvaPng(std::wstring(base) + L"_certa.png", c.certa, LARG, ALT); salvaPng(std::wstring(base) + L"_interpolada.png", saida, LARG, ALT);
        salvaPng(std::wstring(base) + L"_mistura.png", mix, LARG, ALT); salvaPng(std::wstring(base) + L"_erro_interp_x4.png", diferenca(saida, c.certa), LARG, ALT);
    }
    printf("\n%s\n", tudoOk ? "METAS ATINGIDAS" : "METAS NAO ATINGIDAS");
    return tudoOk ? 0 : 1;
}
