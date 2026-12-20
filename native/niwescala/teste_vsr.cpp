// Teste da IA de aumento da NVIDIA (RTX Video Super Resolution) pelo processador de vídeo do D3D11.
// Pega uma imagem, reduz pela metade, aumenta 2x de volta (com e sem a IA) e compara com a original.
// Uso: teste_vsr.exe <imagem.jpg> <pasta de saída> [nv12]
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include <wincodec.h>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>
#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "ole32.lib")

static const GUID NVIDIA_PPE = { 0xd43ce1b3, 0x1f4b, 0x48ac, { 0xba, 0xee, 0xc3, 0xc2, 0x53, 0x75, 0xe6, 0xf7 } };
static const GUID INTEL_VPE = { 0xedd1d4b9, 0x8659, 0x4cbc, { 0xa4, 0xd6, 0x98, 0x31, 0xa2, 0x16, 0x3a, 0xc3 } };
static bool g_intel; // testa a super-resolução da Intel (na placa Intel)

struct Img { int w = 0, h = 0; std::vector<BYTE> px; }; // BGRA

static Img carrega(const wchar_t *arq) {
    Img r; IWICImagingFactory *f = nullptr; IWICBitmapDecoder *d = nullptr; IWICBitmapFrameDecode *q = nullptr; IWICFormatConverter *c = nullptr;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f));
    if (FAILED(f->CreateDecoderFromFilename(arq, nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &d))) return r;
    d->GetFrame(0, &q); f->CreateFormatConverter(&c);
    c->Initialize(q, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom);
    UINT w, h; c->GetSize(&w, &h); r.w = w; r.h = h; r.px.resize(w * h * 4);
    c->CopyPixels(nullptr, w * 4, (UINT)r.px.size(), r.px.data());
    c->Release(); q->Release(); d->Release(); f->Release();
    return r;
}

static void salva(const Img &im, const std::wstring &arq) {
    IWICImagingFactory *f = nullptr; IWICStream *s = nullptr; IWICBitmapEncoder *e = nullptr; IWICBitmapFrameEncode *q = nullptr;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f));
    f->CreateStream(&s); s->InitializeFromFilename(arq.c_str(), GENERIC_WRITE);
    f->CreateEncoder(GUID_ContainerFormatPng, nullptr, &e); e->Initialize(s, WICBitmapEncoderNoCache);
    e->CreateNewFrame(&q, nullptr); q->Initialize(nullptr); q->SetSize(im.w, im.h);
    WICPixelFormatGUID fmt = GUID_WICPixelFormat32bppBGRA; q->SetPixelFormat(&fmt);
    q->WritePixels(im.h, im.w * 4, (UINT)im.px.size(), (BYTE *)im.px.data());
    q->Commit(); e->Commit(); q->Release(); e->Release(); s->Release(); f->Release();
}

static Img metade(const Img &a) {
    Img r; r.w = a.w / 2; r.h = a.h / 2; r.px.resize(r.w * r.h * 4);
    for (int y = 0; y < r.h; y++) for (int x = 0; x < r.w; x++) for (int k = 0; k < 4; k++) {
        int s = a.px[((2 * y) * a.w + 2 * x) * 4 + k] + a.px[((2 * y) * a.w + 2 * x + 1) * 4 + k] + a.px[((2 * y + 1) * a.w + 2 * x) * 4 + k] + a.px[((2 * y + 1) * a.w + 2 * x + 1) * 4 + k];
        r.px[(y * r.w + x) * 4 + k] = (BYTE)((s + 2) / 4);
    }
    return r;
}

static double psnr(const Img &a, const Img &b) {
    double se = 0; long n = 0;
    for (int y = 0; y < b.h && y < a.h; y++) for (int x = 0; x < b.w && x < a.w; x++) for (int k = 0; k < 3; k++) { double d = (double)a.px[(y * a.w + x) * 4 + k] - b.px[(y * b.w + x) * 4 + k]; se += d * d; n++; }
    return 10 * log10(255.0 * 255.0 / (se / n));
}

// aumenta 2x pelo processador de vídeo; ia = liga a extensão da NVIDIA
static bool g_nv12, g_janela, g_naTela;
// BGRA -> NV12 (BT.709, faixa de vídeo)
static std::vector<BYTE> paraNv12(const Img &p) {
    std::vector<BYTE> o(p.w * p.h * 3 / 2);
    for (int y = 0; y < p.h; y++) for (int x = 0; x < p.w; x++) {
        const BYTE *c = &p.px[(y * p.w + x) * 4]; double B = c[0], G = c[1], R = c[2];
        o[y * p.w + x] = (BYTE)(16 + (0.2126 * R + 0.7152 * G + 0.0722 * B) * 219 / 255 + 0.5);
    }
    BYTE *uv = &o[p.w * p.h];
    for (int y = 0; y < p.h / 2; y++) for (int x = 0; x < p.w / 2; x++) {
        double R = 0, G = 0, B = 0;
        for (int k = 0; k < 4; k++) { const BYTE *c = &p.px[((2 * y + k / 2) * p.w + 2 * x + k % 2) * 4]; B += c[0]; G += c[1]; R += c[2]; }
        R /= 4; G /= 4; B /= 4;
        double Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
        uv[y * p.w + 2 * x] = (BYTE)(128 + (B - Y) / 1.8556 * 224 / 255 + 0.5);
        uv[y * p.w + 2 * x + 1] = (BYTE)(128 + (R - Y) / 1.5748 * 224 / 255 + 0.5);
    }
    return o;
}

static Img aumenta(ID3D11Device *dev, ID3D11DeviceContext *ctx, const Img &p, bool ia, HRESULT *hrIa) {
    Img r; r.w = p.w * 2; r.h = p.h * 2; r.px.resize(r.w * r.h * 4);
    ID3D11VideoDevice *vd = nullptr; ID3D11VideoContext *vc = nullptr;
    dev->QueryInterface(IID_PPV_ARGS(&vd)); ctx->QueryInterface(IID_PPV_ARGS(&vc));
    D3D11_TEXTURE2D_DESC td = {}; td.Width = p.w; td.Height = p.h; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1; td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    D3D11_SUBRESOURCE_DATA sd = { p.px.data(), (UINT)p.w * 4, 0 };
    ID3D11Texture2D *ent = nullptr;
    std::vector<BYTE> nv;
    if (g_nv12) {
        // NV12 não aceita dados na criação: passa por uma textura de cópia (plano Y e, logo abaixo, o UV)
        nv = paraNv12(p);
        td.Format = DXGI_FORMAT_NV12; td.BindFlags = 0; td.Usage = D3D11_USAGE_STAGING; td.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        ID3D11Texture2D *cop = nullptr;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &cop))) { printf("textura de copia NV12 falhou\n"); exit(5); }
        D3D11_MAPPED_SUBRESOURCE m; ctx->Map(cop, 0, D3D11_MAP_WRITE, 0, &m);
        for (int y = 0; y < p.h * 3 / 2; y++) memcpy((BYTE *)m.pData + y * m.RowPitch, &nv[y * p.w], p.w);
        ctx->Unmap(cop, 0);
        td.Usage = D3D11_USAGE_DEFAULT; td.CPUAccessFlags = 0; td.BindFlags = D3D11_BIND_DECODER;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, &ent))) { printf("textura NV12 falhou\n"); exit(5); }
        ctx->CopyResource(ent, cop); cop->Release();
    } else if (FAILED(dev->CreateTexture2D(&td, &sd, &ent))) { printf("textura de entrada falhou\n"); exit(5); }
    td.Usage = D3D11_USAGE_DEFAULT; td.CPUAccessFlags = 0;
    td.Format = DXGI_FORMAT_B8G8R8A8_UNORM; td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    td.Width = r.w; td.Height = r.h; ID3D11Texture2D *sai = nullptr;
    IDXGISwapChain1 *sc = nullptr; HWND jan = nullptr;
    if (g_janela) {
        // saída direto na tela de uma janela (como os players de vídeo e o navegador fazem)
        WNDCLASSW wc = {}; wc.lpfnWndProc = DefWindowProcW; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"TesteVsr"; RegisterClassW(&wc);
        RECT rj = { 0, 0, r.w, r.h }; AdjustWindowRect(&rj, WS_OVERLAPPEDWINDOW, FALSE);
        jan = CreateWindowW(L"TesteVsr", L"Teste VSR", WS_OVERLAPPEDWINDOW, g_naTela ? 0 : -6000, 0, rj.right - rj.left, rj.bottom - rj.top, nullptr, nullptr, wc.hInstance, nullptr);
        ShowWindow(jan, SW_SHOWNOACTIVATE);
        IDXGIDevice *dd = nullptr; IDXGIAdapter *da = nullptr; IDXGIFactory2 *df = nullptr;
        dev->QueryInterface(IID_PPV_ARGS(&dd)); dd->GetAdapter(&da); da->GetParent(IID_PPV_ARGS(&df));
        DXGI_SWAP_CHAIN_DESC1 sd1 = {}; sd1.Width = r.w; sd1.Height = r.h; sd1.Format = DXGI_FORMAT_B8G8R8A8_UNORM; sd1.SampleDesc.Count = 1;
        sd1.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd1.BufferCount = 2; sd1.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
        if (FAILED(df->CreateSwapChainForHwnd(dev, jan, &sd1, nullptr, nullptr, &sc))) { printf("swapchain falhou\n"); exit(6); }
        sc->GetBuffer(0, IID_PPV_ARGS(&sai));
        df->Release(); da->Release(); dd->Release();
    } else dev->CreateTexture2D(&td, nullptr, &sai);
    td.BindFlags = 0; td.Usage = D3D11_USAGE_STAGING; td.CPUAccessFlags = D3D11_CPU_ACCESS_READ; ID3D11Texture2D *le = nullptr; dev->CreateTexture2D(&td, nullptr, &le);
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd = {}; cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    cd.InputWidth = p.w; cd.InputHeight = p.h; cd.OutputWidth = r.w; cd.OutputHeight = r.h; cd.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
    cd.InputFrameRate = { 60, 1 }; cd.OutputFrameRate = { 60, 1 };
    ID3D11VideoProcessorEnumerator *en = nullptr; ID3D11VideoProcessor *vp = nullptr;
    vd->CreateVideoProcessorEnumerator(&cd, &en); vd->CreateVideoProcessor(en, 0, &vp);
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC iv = {}; iv.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ov = {}; ov.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    ID3D11VideoProcessorInputView *vi = nullptr; ID3D11VideoProcessorOutputView *vo = nullptr;
    vd->CreateVideoProcessorInputView(ent, en, &iv, &vi); vd->CreateVideoProcessorOutputView(sai, en, &ov, &vo);
    RECT rs = { 0, 0, p.w, p.h }, rd = { 0, 0, r.w, r.h };
    vc->VideoProcessorSetStreamSourceRect(vp, 0, TRUE, &rs); vc->VideoProcessorSetStreamDestRect(vp, 0, TRUE, &rd);
    vc->VideoProcessorSetOutputTargetRect(vp, TRUE, &rd);
    vc->VideoProcessorSetStreamFrameFormat(vp, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
    vc->VideoProcessorSetStreamAutoProcessingMode(vp, 0, FALSE);
    ID3D11VideoContext1 *vc1 = nullptr;
    if (SUCCEEDED(vc->QueryInterface(IID_PPV_ARGS(&vc1)))) {
        vc1->VideoProcessorSetStreamColorSpace1(vp, 0, g_nv12 ? DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709 : DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        vc1->VideoProcessorSetOutputColorSpace1(vp, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        vc1->Release();
    }
    if (ia && g_intel) {
        // Intel VSR: versão 3, modo pré-processamento, escala VSR (como no mpv)
        struct { UINT funcao; const void *param; } ext; UINT ver = 3, modo = 1, esc = 2;
        ext = { 0x1, &ver }; *hrIa = vc->VideoProcessorSetOutputExtension(vp, &INTEL_VPE, sizeof ext, &ext);
        if (SUCCEEDED(*hrIa)) { ext = { 0x20, &modo }; *hrIa = vc->VideoProcessorSetOutputExtension(vp, &INTEL_VPE, sizeof ext, &ext); }
        if (SUCCEEDED(*hrIa)) { ext = { 0x37, &esc }; *hrIa = vc->VideoProcessorSetStreamExtension(vp, 0, &INTEL_VPE, sizeof ext, &ext); }
    } else if (ia) {
        struct { UINT version, method, enable; } ext = { 1, 2, 1 };
        *hrIa = vc->VideoProcessorSetStreamExtension(vp, 0, &NVIDIA_PPE, sizeof ext, &ext);
    }
    D3D11_VIDEO_PROCESSOR_STREAM st = {}; st.Enable = TRUE; st.pInputSurface = vi;
    // alguns drivers só ligam a IA depois de alguns quadros: processa várias vezes
    int n = sc ? 60 : 8;
    for (int i = 0; i < n; i++) {
        vc->VideoProcessorBlt(vp, vo, i, 1, &st);
        if (i == n - 1) ctx->CopyResource(le, sai);
        if (sc) { sc->Present(1, 0); MSG msg; while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&msg); }
    }
    if (sc) { sc->Release(); DestroyWindow(jan); }
    D3D11_MAPPED_SUBRESOURCE m; ctx->Map(le, 0, D3D11_MAP_READ, 0, &m);
    for (int y = 0; y < r.h; y++) memcpy(&r.px[y * r.w * 4], (BYTE *)m.pData + y * m.RowPitch, r.w * 4);
    ctx->Unmap(le, 0);
    vi->Release(); vo->Release(); vp->Release(); en->Release(); le->Release(); sai->Release(); ent->Release(); vc->Release(); vd->Release();
    return r;
}

int wmain(int argc, wchar_t **argv) {
    if (argc < 3) { printf("uso: teste_vsr <imagem> <pasta>\n"); return 1; }
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    Img orig = carrega(argv[1]);
    if (!orig.w) { printf("não abriu a imagem\n"); return 2; }
    orig.w &= ~1; orig.h &= ~1; // tamanho par (a imagem é lida com a largura original na linha)
    Img o2 = carrega(argv[1]); orig.px.assign(o2.px.size(), 0);
    for (int y = 0; y < orig.h; y++) memcpy(&orig.px[y * orig.w * 4], &o2.px[y * o2.w * 4], orig.w * 4);
    Img peq = metade(orig);
    for (int i = 3; i < argc; i++) { if (!wcscmp(argv[i], L"nv12")) g_nv12 = true; if (!wcscmp(argv[i], L"janela")) g_janela = true; if (!wcscmp(argv[i], L"tela")) g_janela = g_naTela = true; if (!wcscmp(argv[i], L"intel")) g_intel = true; }
    printf("entrada: %s\n", g_nv12 ? "NV12" : "BGRA");
    // placa NVIDIA
    IDXGIFactory1 *fab = nullptr; CreateDXGIFactory1(IID_PPV_ARGS(&fab));
    IDXGIAdapter1 *ad = nullptr, *nv = nullptr;
    for (UINT i = 0; fab->EnumAdapters1(i, &ad) != DXGI_ERROR_NOT_FOUND; i++) { DXGI_ADAPTER_DESC1 d; ad->GetDesc1(&d); if (d.VendorId == (g_intel ? 0x8086u : 0x10DEu) && !nv) { nv = ad; wprintf(L"placa: %s\n", d.Description); } else ad->Release(); }
    ID3D11Device *dev = nullptr; ID3D11DeviceContext *ctx = nullptr;
    if (FAILED(D3D11CreateDevice(nv, nv ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION, &dev, nullptr, &ctx))) { printf("sem D3D11\n"); return 3; }
    HRESULT hr = 0;
    Img comum = aumenta(dev, ctx, peq, false, &hr);
    LARGE_INTEGER f, t0, t1; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&t0);
    Img ia = aumenta(dev, ctx, peq, true, &hr);
    QueryPerformanceCounter(&t1);
    printf("extensao da IA: hr=0x%08lX\n", (unsigned long)hr);
    printf("original %dx%d -> pequena %dx%d -> 2x\n", orig.w, orig.h, peq.w, peq.h);
    printf("PSNR comum=%.2f dB  IA=%.2f dB  (maior = mais perto da original)\n", psnr(orig, comum), psnr(orig, ia));
    long dif = 0; for (size_t i = 0; i < ia.px.size(); i++) if (ia.px[i] != comum.px[i]) dif++;
    printf("pixels diferentes entre comum e IA: %ld de %zu\n", dif, ia.px.size());
    std::wstring d = argv[2];
    salva(orig, d + L"\\original.png"); salva(comum, d + L"\\comum.png"); salva(ia, d + L"\\ia.png");
    return 0;
}
