// "Jogo" de teste do Niw Escala: mostra uma imagem reduzida pela metade numa janela (fora da tela) e mexe um
// quadradinho no canto para a captura do Windows continuar recebendo quadros. Desenha por Direct3D 11, como um
// jogo: janela GDI inteira fora da tela não é pintada pelo Windows (a captura sairia branca).
// Uso: teste_jogo.exe <imagem> <segundos> [fps]   (escreve o pid e a janela na saída; com fps, a imagem anda a um FPS fixo)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <timeapi.h>
#include <wincodec.h>
#include <cstdio>
#include <vector>
#include <d3d11.h>
#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "winmm.lib")

static int W, H; static std::vector<BYTE> g_px; static int g_quadro;

static LRESULT CALLBACK wnd(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    if (m == WM_DESTROY) { PostQuitMessage(0); return 0; }
    return DefWindowProcW(w, m, wp, lp);
}

int wmain(int argc, wchar_t **argv) {
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    IWICImagingFactory *f; IWICBitmapDecoder *d; IWICBitmapFrameDecode *q; IWICBitmapScaler *s; IWICFormatConverter *c;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f));
    if (FAILED(f->CreateDecoderFromFilename(argv[1], nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &d))) return 1;
    d->GetFrame(0, &q); UINT ow, oh; q->GetSize(&ow, &oh);
    W = (ow / 2) & ~1; H = (oh / 2) & ~1;
    f->CreateBitmapScaler(&s); s->Initialize(q, W, H, WICBitmapInterpolationModeFant);
    f->CreateFormatConverter(&c); c->Initialize(s, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom);
    g_px.resize(W * H * 4); c->CopyPixels(nullptr, W * 4, (UINT)g_px.size(), g_px.data());
    WNDCLASSW wc = {}; wc.lpfnWndProc = wnd; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"TesteJogo"; RegisterClassW(&wc);
    RECT r = { 0, 0, W, H }; AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, FALSE);
    HWND w = CreateWindowW(L"TesteJogo", L"Jogo de teste", WS_OVERLAPPEDWINDOW, -5000, 100, r.right - r.left, r.bottom - r.top, nullptr, nullptr, wc.hInstance, nullptr);
    ShowWindow(w, SW_SHOWNOACTIVATE);
    printf("pid=%lu janela=%llu tam=%dx%d\n", GetCurrentProcessId(), (unsigned long long)(ULONG_PTR)w, W, H); fflush(stdout);
    DXGI_SWAP_CHAIN_DESC sd = {}; sd.BufferCount = 2; sd.BufferDesc.Width = W; sd.BufferDesc.Height = H; sd.BufferDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.OutputWindow = w; sd.SampleDesc.Count = 1; sd.Windowed = TRUE; sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    IDXGISwapChain *sc; ID3D11Device *dev; ID3D11DeviceContext *ctx;
    if (FAILED(D3D11CreateDeviceAndSwapChain(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, nullptr, &ctx))) return 3;
    D3D11_TEXTURE2D_DESC td = {}; td.Width = W; td.Height = H; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_B8G8R8A8_UNORM; td.SampleDesc.Count = 1;
    D3D11_SUBRESOURCE_DATA dd = { g_px.data(), (UINT)W * 4, 0 };
    ID3D11Texture2D *img; dev->CreateTexture2D(&td, &dd, &img);
    DWORD ate = GetTickCount() + _wtoi(argv[2]) * 1000;
    // terceiro argumento (FPS): movimento contínuo a um FPS fixo, para testar a geração de quadros. A imagem anda
    // 4 pixels por quadro para o lado (dando a volta); o ritmo vem do relógio, não da tela.
    int fps = argc > 3 ? _wtoi(argv[3]) : 0; LARGE_INTEGER fq, t0; QueryPerformanceFrequency(&fq); QueryPerformanceCounter(&t0);
    if (fps > 0) timeBeginPeriod(1);
    while (GetTickCount() < ate) {
        MSG m; while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
        if (fps > 0) { // espera a hora do próximo quadro
            for (;;) { LARGE_INTEGER n; QueryPerformanceCounter(&n); double falta = (double)g_quadro / fps * 1000.0 - (double)(n.QuadPart - t0.QuadPart) * 1000.0 / fq.QuadPart; if (falta <= 0) break; Sleep(falta > 2 ? 1 : 0); }
        }
        ID3D11Texture2D *bb; sc->GetBuffer(0, __uuidof(ID3D11Texture2D), (void **)&bb);
        if (fps > 0) {
            UINT s = (UINT)((g_quadro * 4) % W);
            D3D11_BOX b1 = { s, 0, 0, (UINT)W, (UINT)H, 1 }, b2 = { 0, 0, 0, s, (UINT)H, 1 };
            ctx->CopySubresourceRegion(bb, 0, 0, 0, 0, img, 0, &b1);
            if (s) ctx->CopySubresourceRegion(bb, 0, W - s, 0, 0, img, 0, &b2);
            bb->Release(); sc->Present(0, 0); g_quadro++;
            continue;
        }
        ctx->CopyResource(bb, img);
        // quadradinho que anda (só a primeira linha da imagem; o resto fica igual para comparar)
        static BYTE preto[16] = {}; D3D11_BOX cx = { (UINT)(g_quadro % 20) * 2, 0, 0, (UINT)(g_quadro % 20) * 2 + 4, 1, 1 };
        ctx->UpdateSubresource(bb, 0, &cx, preto, 16, 16);
        bb->Release(); sc->Present(1, 0); g_quadro++;
    }
    return 0;
}
