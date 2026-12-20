// Niw Escala — upscale de qualquer jogo, no esquema do Lossless Scaling: o jogo roda em janela numa resolução
// menor, o Niw Escala captura a janela (captura oficial do Windows) e mostra a imagem aumentada numa janela
// por cima, na tela inteira. A janela de cima deixa o mouse passar para o jogo e fica fora da própria captura.
//
// Modos:
//   ia    — IA de aumento da NVIDIA (RTX Video Super Resolution, RTX 20 ou mais nova), pelo processador de
//           vídeo do D3D11. O driver só aplica a IA quando a saída é a tela de uma janela (swapchain): por isso
//           o aumento vai direto para o back buffer.
//   comum — aumento comum do processador de vídeo (qualquer placa).
//
// Uso: niwescala.exe --pid <pid> | --hwnd <janela>  [--modo ia|comum] [--log arquivo]
//      testes: [--saida x,y,larg,alt] [--foto arquivo.png] [--segundos N]
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <dwmapi.h>
#include <wincodec.h>
#include <cstdio>
#include <cstdarg>
#include <string>
#include <winrt/base.h>
#include <winrt/windows.foundation.h>
#include <winrt/windows.graphics.capture.h>
#include <winrt/windows.graphics.directx.direct3d11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "dwmapi.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "windowsapp.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "ole32.lib")

namespace wgc = winrt::Windows::Graphics::Capture;
namespace wd3d = winrt::Windows::Graphics::DirectX::Direct3D11;

static const GUID NVIDIA_PPE = { 0xd43ce1b3, 0x1f4b, 0x48ac, { 0xba, 0xee, 0xc3, 0xc2, 0x53, 0x75, 0xe6, 0xf7 } };

// ---------------------------------------------------------------- registro
static FILE *g_log;
static void logf_(const char *fmt, ...) {
    SYSTEMTIME st; GetLocalTime(&st);
    char msg[1024]; va_list a; va_start(a, fmt); vsnprintf(msg, sizeof msg, fmt, a); va_end(a);
    if (g_log) { fprintf(g_log, "%04d-%02d-%02d %02d:%02d:%02d [%lu] escala: %s\n", st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, GetCurrentProcessId(), msg); fflush(g_log); }
    printf("%s\n", msg);
}

// ---------------------------------------------------------------- janela do jogo
struct Busca { DWORD pid; HWND melhor; LONG area; };
static BOOL CALLBACK achaJanela(HWND w, LPARAM lp) {
    Busca *b = (Busca *)lp; DWORD pid = 0; GetWindowThreadProcessId(w, &pid);
    RECT r;
    if (pid == b->pid && IsWindowVisible(w) && !GetWindow(w, GW_OWNER) && GetClientRect(w, &r)) {
        LONG area = (r.right - r.left) * (r.bottom - r.top);
        if (area > b->area) { b->area = area; b->melhor = w; }
    }
    return TRUE;
}

// ---------------------------------------------------------------- foto (testes)
static void salvaPng(ID3D11Device *dev, ID3D11DeviceContext *ctx, ID3D11Texture2D *tex, const wchar_t *arq) {
    D3D11_TEXTURE2D_DESC td; tex->GetDesc(&td);
    td.BindFlags = 0; td.Usage = D3D11_USAGE_STAGING; td.CPUAccessFlags = D3D11_CPU_ACCESS_READ; td.MiscFlags = 0;
    winrt::com_ptr<ID3D11Texture2D> le;
    if (FAILED(dev->CreateTexture2D(&td, nullptr, le.put()))) return;
    ctx->CopyResource(le.get(), tex);
    D3D11_MAPPED_SUBRESOURCE m;
    if (FAILED(ctx->Map(le.get(), 0, D3D11_MAP_READ, 0, &m))) return;
    winrt::com_ptr<IWICImagingFactory> f; winrt::com_ptr<IWICStream> s; winrt::com_ptr<IWICBitmapEncoder> e; winrt::com_ptr<IWICBitmapFrameEncode> q;
    CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(f.put()));
    f->CreateStream(s.put()); s->InitializeFromFilename(arq, GENERIC_WRITE);
    f->CreateEncoder(GUID_ContainerFormatPng, nullptr, e.put()); e->Initialize(s.get(), WICBitmapEncoderNoCache);
    e->CreateNewFrame(q.put(), nullptr); q->Initialize(nullptr); q->SetSize(td.Width, td.Height);
    WICPixelFormatGUID fmt = GUID_WICPixelFormat32bppBGRA; q->SetPixelFormat(&fmt);
    // a tela não tem transparência: alfa cheio para a foto não sair apagada
    for (UINT y = 0; y < td.Height; y++) { BYTE *l = (BYTE *)m.pData + y * m.RowPitch; for (UINT x = 0; x < td.Width; x++) l[x * 4 + 3] = 255; }
    q->WritePixels(td.Height, m.RowPitch, m.RowPitch * td.Height, (BYTE *)m.pData);
    q->Commit(); e->Commit();
    ctx->Unmap(le.get(), 0);
    logf_("foto da saída salva");
}

// ---------------------------------------------------------------- janela de saída
static LRESULT CALLBACK wndSaida(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    if (m == WM_NCHITTEST) return HTTRANSPARENT; // o mouse passa para o jogo
    return DefWindowProcW(w, m, wp, lp);
}

static HWND criaSaida(const RECT &r) {
    WNDCLASSW wc = {}; wc.lpfnWndProc = wndSaida; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"NiwEscala";
    wc.hCursor = LoadCursorW(nullptr, (LPCWSTR)IDC_ARROW);
    RegisterClassW(&wc);
    DWORD ex = WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOREDIRECTIONBITMAP;
    HWND w = CreateWindowExW(ex, L"NiwEscala", L"Niw Escala", WS_POPUP, r.left, r.top, r.right - r.left, r.bottom - r.top, nullptr, nullptr, wc.hInstance, nullptr);
    SetLayeredWindowAttributes(w, 0, 255, LWA_ALPHA);
    SetWindowDisplayAffinity(w, WDA_EXCLUDEFROMCAPTURE); // a captura do jogo não pega a própria saída
    ShowWindow(w, SW_SHOWNOACTIVATE);
    return w;
}

// ---------------------------------------------------------------- aumento (processador de vídeo)
struct Escala {
    winrt::com_ptr<ID3D11VideoDevice> vd;
    winrt::com_ptr<ID3D11VideoContext> vc;
    winrt::com_ptr<ID3D11VideoProcessorEnumerator> en;
    winrt::com_ptr<ID3D11VideoProcessor> vp;
    winrt::com_ptr<ID3D11VideoProcessorInputView> vi;
    winrt::com_ptr<ID3D11VideoProcessorOutputView> vo;
    UINT ew = 0, eh = 0, sw = 0, sh = 0;
    bool ia = false, iaOk = false;
};

static bool preparaEscala(Escala &e, ID3D11Device *dev, ID3D11Texture2D *ent, ID3D11Texture2D *bb, UINT ew, UINT eh, UINT sw, UINT sh, const RECT &dest) {
    e.en = nullptr; e.vp = nullptr; e.vi = nullptr; e.vo = nullptr;
    D3D11_VIDEO_PROCESSOR_CONTENT_DESC cd = {}; cd.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
    cd.InputWidth = ew; cd.InputHeight = eh; cd.OutputWidth = sw; cd.OutputHeight = sh; cd.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
    cd.InputFrameRate = { 60, 1 }; cd.OutputFrameRate = { 60, 1 };
    if (FAILED(e.vd->CreateVideoProcessorEnumerator(&cd, e.en.put())) || FAILED(e.vd->CreateVideoProcessor(e.en.get(), 0, e.vp.put()))) return false;
    D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC iv = {}; iv.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
    D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC ov = {}; ov.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D;
    if (FAILED(e.vd->CreateVideoProcessorInputView(ent, e.en.get(), &iv, e.vi.put())) || FAILED(e.vd->CreateVideoProcessorOutputView(bb, e.en.get(), &ov, e.vo.put()))) return false;
    ID3D11VideoContext *vc = e.vc.get(); ID3D11VideoProcessor *vp = e.vp.get();
    RECT rs = { 0, 0, (LONG)ew, (LONG)eh }, rt = { 0, 0, (LONG)sw, (LONG)sh };
    vc->VideoProcessorSetStreamSourceRect(vp, 0, TRUE, &rs);
    vc->VideoProcessorSetStreamDestRect(vp, 0, TRUE, &dest);
    vc->VideoProcessorSetOutputTargetRect(vp, TRUE, &rt);
    D3D11_VIDEO_COLOR preto = {}; preto.RGBA.A = 1; // faixas pretas fora da imagem
    vc->VideoProcessorSetOutputBackgroundColor(vp, FALSE, &preto);
    vc->VideoProcessorSetStreamFrameFormat(vp, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
    vc->VideoProcessorSetStreamAutoProcessingMode(vp, 0, FALSE);
    winrt::com_ptr<ID3D11VideoContext1> vc1;
    if (e.vc.try_as(vc1)) {
        vc1->VideoProcessorSetStreamColorSpace1(vp, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        vc1->VideoProcessorSetOutputColorSpace1(vp, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
    }
    e.iaOk = false;
    if (e.ia) {
        struct { UINT version, method, enable; } ext = { 1, 2, 1 };
        HRESULT hr = vc->VideoProcessorSetStreamExtension(vp, 0, &NVIDIA_PPE, sizeof ext, &ext);
        e.iaOk = SUCCEEDED(hr);
        logf_("IA da NVIDIA %s (0x%08lX)", e.iaOk ? "ligada" : "recusada pelo driver", (unsigned long)hr);
    }
    e.ew = ew; e.eh = eh; e.sw = sw; e.sh = sh;
    return true;
}

// ---------------------------------------------------------------- principal
int wmain(int argc, wchar_t **argv) {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    DWORD pid = 0; HWND jogo = nullptr; std::wstring modo = L"ia", foto; RECT saidaTeste = {}; bool temSaida = false; int segundos = 0;
    for (int i = 1; i < argc; i++) {
        std::wstring a = argv[i]; const wchar_t *v = i + 1 < argc ? argv[i + 1] : L"";
        if (a == L"--pid") { pid = wcstoul(v, nullptr, 10); i++; }
        else if (a == L"--hwnd") { jogo = (HWND)(ULONG_PTR)wcstoull(v, nullptr, 0); i++; }
        else if (a == L"--modo") { modo = v; i++; }
        else if (a == L"--log") { _wfopen_s(&g_log, v, L"ab"); i++; }
        else if (a == L"--foto") { foto = v; i++; }
        else if (a == L"--segundos") { segundos = _wtoi(v); i++; }
        else if (a == L"--saida") { int x, y, w, h; if (swscanf_s(v, L"%d,%d,%d,%d", &x, &y, &w, &h) == 4) { saidaTeste = { x, y, x + w, y + h }; temSaida = true; } i++; }
    }
    // a janela do jogo pode demorar a aparecer
    for (int t = 0; !jogo && pid && t < 600; t++) {
        Busca b = { pid, nullptr, 0 }; EnumWindows(achaJanela, (LPARAM)&b);
        RECT c; if (b.melhor && GetClientRect(b.melhor, &c) && c.right >= 320 && c.bottom >= 200) jogo = b.melhor;
        else Sleep(500);
    }
    if (!jogo || !IsWindow(jogo)) { logf_("janela do jogo não encontrada"); return 2; }

    // placa: a da NVIDIA para a IA; senão a padrão
    winrt::com_ptr<IDXGIFactory1> fab; CreateDXGIFactory1(IID_PPV_ARGS(fab.put()));
    winrt::com_ptr<IDXGIAdapter1> placa;
    if (modo == L"ia") {
        winrt::com_ptr<IDXGIAdapter1> a;
        for (UINT i = 0; fab->EnumAdapters1(i, a.put()) != DXGI_ERROR_NOT_FOUND; i++) { DXGI_ADAPTER_DESC1 d; a->GetDesc1(&d); if (d.VendorId == 0x10DE) { placa = a; break; } a = nullptr; }
        if (!placa) { logf_("sem placa NVIDIA: modo comum"); modo = L"comum"; }
    }
    winrt::com_ptr<ID3D11Device> dev; winrt::com_ptr<ID3D11DeviceContext> ctx;
    if (FAILED(D3D11CreateDevice(placa.get(), placa ? D3D_DRIVER_TYPE_UNKNOWN : D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT, nullptr, 0, D3D11_SDK_VERSION, dev.put(), nullptr, ctx.put()))) { logf_("não consegui criar o Direct3D 11"); return 3; }
    // o mesmo dispositivo é usado pela thread da captura
    winrt::com_ptr<ID3D11Multithread> mt; if (ctx.try_as(mt)) mt->SetMultithreadProtected(TRUE);

    // saída: o monitor do jogo inteiro
    RECT rs = saidaTeste;
    if (!temSaida) { MONITORINFO mi = { sizeof mi }; GetMonitorInfoW(MonitorFromWindow(jogo, MONITOR_DEFAULTTONEAREST), &mi); rs = mi.rcMonitor; }
    UINT sw = rs.right - rs.left, sh = rs.bottom - rs.top;
    HWND saida = criaSaida(rs);
    winrt::com_ptr<IDXGIDevice> dd = dev.as<IDXGIDevice>(); winrt::com_ptr<IDXGIAdapter> da; dd->GetAdapter(da.put());
    winrt::com_ptr<IDXGIFactory2> f2; da->GetParent(IID_PPV_ARGS(f2.put()));
    DXGI_SWAP_CHAIN_DESC1 sd = {}; sd.Width = sw; sd.Height = sh; sd.Format = DXGI_FORMAT_B8G8R8A8_UNORM; sd.SampleDesc.Count = 1;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.BufferCount = 2; sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    winrt::com_ptr<IDXGISwapChain1> sc;
    HRESULT hr = f2->CreateSwapChainForHwnd(dev.get(), saida, &sd, nullptr, nullptr, sc.put());
    if (FAILED(hr)) { logf_("não consegui criar a tela de saída (0x%08lX)", (unsigned long)hr); return 4; }
    winrt::com_ptr<ID3D11Texture2D> bb; sc->GetBuffer(0, IID_PPV_ARGS(bb.put()));

    // captura da janela do jogo
    auto interop = winrt::get_activation_factory<wgc::GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    wgc::GraphicsCaptureItem item{ nullptr };
    hr = interop->CreateForWindow(jogo, winrt::guid_of<wgc::GraphicsCaptureItem>(), winrt::put_abi(item));
    if (FAILED(hr)) { logf_("a captura do Windows recusou a janela do jogo (0x%08lX)", (unsigned long)hr); return 5; }
    winrt::com_ptr<IInspectable> insp; CreateDirect3D11DeviceFromDXGIDevice(dd.get(), insp.put());
    auto d3d = insp.as<wd3d::IDirect3DDevice>();
    auto tam = item.Size();
    auto pool = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(d3d, winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, tam);
    auto sessao = pool.CreateCaptureSession(item);
    try { sessao.IsCursorCaptureEnabled(false); } catch (...) {}
    try { sessao.IsBorderRequired(false); } catch (...) {} // Windows 11: sem a borda amarela
    HANDLE chegou = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    pool.FrameArrived([&](auto &&, auto &&) { SetEvent(chegou); });
    sessao.StartCapture();
    logf_("capturando a janela do jogo (%dx%d) para a tela %ux%u, modo %ls", tam.Width, tam.Height, sw, sh, modo.c_str());

    Escala e; e.ia = modo == L"ia";
    dev.as(e.vd); ctx.as(e.vc);
    winrt::com_ptr<ID3D11Texture2D> ent; // área da janela do jogo, sem as bordas
    ULONGLONG inicio = GetTickCount64(); int quadros = 0; bool fotoFeita = false;
    ULONGLONG ultimoResumo = inicio; int quadrosResumo = 0;
    for (;;) {
        MSG msg; while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&msg);
        if (!IsWindow(jogo)) { logf_("o jogo fechou"); break; }
        if (segundos && GetTickCount64() - inicio > (ULONGLONG)segundos * 1000) break;
        // sem quadro novo (imagem parada): mostra o último de novo, para a tela não ficar sem atualizar
        wgc::Direct3D11CaptureFrame q{ nullptr };
        if (WaitForSingleObject(chegou, 33) == WAIT_OBJECT_0) q = pool.TryGetNextFrame();
        if (!q && !ent) continue;
        if (q) {
        auto ct = q.ContentSize();
        if (ct.Width != tam.Width || ct.Height != tam.Height) {
            // a janela do jogo mudou de tamanho: refaz o pool no tamanho novo
            tam = ct; pool.Recreate(d3d, winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, tam);
            continue;
        }
        auto acesso = q.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        winrt::com_ptr<ID3D11Texture2D> tex; acesso->GetInterface(IID_PPV_ARGS(tex.put()));
        // área do jogo dentro da imagem capturada (a captura inclui as bordas da janela)
        RECT jan, cli; POINT o = { 0, 0 };
        DwmGetWindowAttribute(jogo, DWMWA_EXTENDED_FRAME_BOUNDS, &jan, sizeof jan);
        GetClientRect(jogo, &cli); ClientToScreen(jogo, &o);
        UINT cx = (UINT)std::max(0L, o.x - jan.left), cy = (UINT)std::max(0L, o.y - jan.top);
        UINT ew = std::min((UINT)cli.right, (UINT)tam.Width - cx), eh = std::min((UINT)cli.bottom, (UINT)tam.Height - cy);
        if (ew < 16 || eh < 16) continue;
        if (!ent || e.ew != ew || e.eh != eh) {
            ent = nullptr;
            D3D11_TEXTURE2D_DESC td = {}; td.Width = ew; td.Height = eh; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
            td.SampleDesc.Count = 1; td.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
            dev->CreateTexture2D(&td, nullptr, ent.put());
            // mantém a proporção do jogo dentro da tela (faixas pretas no que sobrar)
            double k = std::min((double)sw / ew, (double)sh / eh);
            LONG dw = (LONG)(ew * k + 0.5), dh = (LONG)(eh * k + 0.5);
            RECT dest = { (LONG)(sw - dw) / 2, (LONG)(sh - dh) / 2, (LONG)(sw - dw) / 2 + dw, (LONG)(sh - dh) / 2 + dh };
            if (!preparaEscala(e, dev.get(), ent.get(), bb.get(), ew, eh, sw, sh, dest)) { logf_("o processador de vídeo recusou %ux%u -> %ux%u", ew, eh, sw, sh); return 6; }
            logf_("jogo %ux%u aumentado para %ldx%ld (%.2fx)", ew, eh, dw, dh, k);
        }
        D3D11_BOX caixa = { cx, cy, 0, cx + ew, cy + eh, 1 };
        ctx->CopySubresourceRegion(ent.get(), 0, 0, 0, 0, tex.get(), 0, &caixa);
        q.Close();
        }
        D3D11_VIDEO_PROCESSOR_STREAM st = {}; st.Enable = TRUE; st.pInputSurface = e.vi.get();
        e.vc->VideoProcessorBlt(e.vp.get(), e.vo.get(), quadros, 1, &st);
        quadros++; quadrosResumo++;
        // a IA leva alguns quadros para entrar
        if (!foto.empty() && !fotoFeita && quadros >= 60) { salvaPng(dev.get(), ctx.get(), bb.get(), foto.c_str()); fotoFeita = true; }
        sc->Present(1, 0);
        if (GetTickCount64() - ultimoResumo > 10000) {
            logf_("%.1f quadros por segundo na saída", quadrosResumo * 1000.0 / (GetTickCount64() - ultimoResumo));
            ultimoResumo = GetTickCount64(); quadrosResumo = 0;
        }
    }
    sessao.Close(); pool.Close();
    DestroyWindow(saida);
    logf_("fim (%d quadros)", quadros);
    return 0;
}
