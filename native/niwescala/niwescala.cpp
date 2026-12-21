// Niw Escala — upscale de qualquer jogo, no esquema do Lossless Scaling: o jogo roda em janela numa resolução
// menor, o Niw Escala captura a janela (captura oficial do Windows) e mostra a imagem aumentada numa janela
// por cima, na tela inteira. A janela de cima deixa o mouse passar para o jogo e fica fora da própria captura.
//
// Modos:
//   ia    — IA de aumento da NVIDIA (RTX Video Super Resolution, RTX 20 ou mais nova), pelo processador de
//           vídeo do D3D11. O driver só aplica a IA quando a saída é a tela de uma janela (swapchain): por isso
//           o aumento vai direto para o back buffer.
//   intel — super-resolução da Intel (placas Intel novas: Arc, Iris Xe), pelo mesmo caminho.
//   rede  — rede neural própria (rede.h), em compute shaders: qualquer placa (AMD, Intel antigas). Versão
//           leve nas placas integradas.
//   comum — aumento comum do processador de vídeo (qualquer placa).
//
// Uso: niwescala.exe --pid <pid> | --hwnd <janela>  [--modo ia|comum] [--log arquivo]
//      testes: [--saida x,y,larg,alt] [--foto arquivo.png] [--segundos N] [--cursor-teste x,y]
// Mouse: com o jogo na frente, o cursor de verdade fica preso na área do jogo (que está pequena, por baixo) e
// escondido; o Niw Escala desenha o cursor na posição correspondente da imagem aumentada. Fora do jogo
// (Alt+Tab), a imagem aumentada some e o cursor volta ao normal. Para parar: evento Local\NiwEscalaParar-<pid>.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <dwmapi.h>
#include <wincodec.h>
#include <d3dcompiler.h>
#include <magnification.h>
#include <cstdio>
#include <cstdarg>
#include <string>
#include <vector>
#include <algorithm>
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
#pragma comment(lib, "d3dcompiler.lib")
#pragma comment(lib, "magnification.lib")
#pragma comment(lib, "gdi32.lib")

namespace wgc = winrt::Windows::Graphics::Capture;
namespace wd3d = winrt::Windows::Graphics::DirectX::Direct3D11;

static const GUID NVIDIA_PPE = { 0xd43ce1b3, 0x1f4b, 0x48ac, { 0xba, 0xee, 0xc3, 0xc2, 0x53, 0x75, 0xe6, 0xf7 } };
static const GUID INTEL_VPE = { 0xedd1d4b9, 0x8659, 0x4cbc, { 0xa4, 0xd6, 0x98, 0x31, 0xa2, 0x16, 0x3a, 0xc3 } };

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
    bool ia = false, iaOk = false, intel = false;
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
    } else if (e.intel) {
        // Intel VSR (como no mpv): versão 3, modo pré-processamento e escala VSR
        struct { UINT funcao; const void *param; } ext; UINT ver = 3, modo = 1, esc = 2;
        ext = { 0x1, &ver }; HRESULT hr = vc->VideoProcessorSetOutputExtension(vp, &INTEL_VPE, sizeof ext, &ext);
        if (SUCCEEDED(hr)) { ext = { 0x20, &modo }; hr = vc->VideoProcessorSetOutputExtension(vp, &INTEL_VPE, sizeof ext, &ext); }
        if (SUCCEEDED(hr)) { ext = { 0x37, &esc }; hr = vc->VideoProcessorSetStreamExtension(vp, 0, &INTEL_VPE, sizeof ext, &ext); }
        e.iaOk = SUCCEEDED(hr);
        logf_("super-resolução da Intel %s (0x%08lX)", e.iaOk ? "ligada" : "recusada pelo driver", (unsigned long)hr);
    }
    e.ew = ew; e.eh = eh; e.sw = sw; e.sh = sh;
    return true;
}

// ---------------------------------------------------------------- cursor
// cursor do Windows virando textura (alfa tirado desenhando sobre preto e sobre branco: vale para todo tipo de cursor)
struct CursorTex { HCURSOR h = nullptr; winrt::com_ptr<ID3D11ShaderResourceView> srv; int w = 0, alt = 0, hx = 0, hy = 0; };
static bool fazCursor(ID3D11Device *dev, HCURSOR hc, CursorTex &c) {
    ICONINFO ii; if (!GetIconInfo(hc, &ii)) return false;
    BITMAP bm = {}; GetObjectW(ii.hbmColor ? ii.hbmColor : ii.hbmMask, sizeof bm, &bm);
    int w = bm.bmWidth, h = ii.hbmColor ? bm.bmHeight : bm.bmHeight / 2;
    c.hx = ii.xHotspot; c.hy = ii.yHotspot;
    if (ii.hbmColor) DeleteObject(ii.hbmColor);
    if (ii.hbmMask) DeleteObject(ii.hbmMask);
    if (w <= 0 || h <= 0 || w > 256 || h > 256) return false;
    BITMAPINFO bi = {}; bi.bmiHeader.biSize = sizeof bi.bmiHeader; bi.bmiHeader.biWidth = w; bi.bmiHeader.biHeight = -h; bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32;
    HDC dc = CreateCompatibleDC(nullptr); void *pp[2]; HBITMAP b[2];
    for (int k = 0; k < 2; k++) {
        b[k] = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &pp[k], nullptr, 0);
        HGDIOBJ v = SelectObject(dc, b[k]);
        memset(pp[k], k ? 255 : 0, w * h * 4);
        DrawIconEx(dc, 0, 0, hc, w, h, 0, nullptr, DI_NORMAL);
        GdiFlush(); SelectObject(dc, v);
    }
    std::vector<BYTE> px(w * h * 4);
    const BYTE *preto = (const BYTE *)pp[0], *branco = (const BYTE *)pp[1];
    for (int i = 0; i < w * h; i++) {
        int a = 255 - ((int)branco[i * 4 + 1] - (int)preto[i * 4 + 1]);
        a = a < 0 ? 0 : a > 255 ? 255 : a;
        // cor já multiplicada pelo alfa (é a cor sobre o preto)
        for (int k = 0; k < 3; k++) px[i * 4 + k] = (BYTE)std::min<int>(preto[i * 4 + k], a);
        px[i * 4 + 3] = (BYTE)a;
    }
    DeleteObject(b[0]); DeleteObject(b[1]); DeleteDC(dc);
    D3D11_TEXTURE2D_DESC td = {}; td.Width = w; td.Height = h; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    td.SampleDesc.Count = 1; td.BindFlags = D3D11_BIND_SHADER_RESOURCE; td.Usage = D3D11_USAGE_IMMUTABLE;
    D3D11_SUBRESOURCE_DATA sd = { px.data(), (UINT)w * 4, 0 };
    winrt::com_ptr<ID3D11Texture2D> tex;
    if (FAILED(dev->CreateTexture2D(&td, &sd, tex.put()))) return false;
    c.srv = nullptr;
    if (FAILED(dev->CreateShaderResourceView(tex.get(), nullptr, c.srv.put()))) return false;
    c.h = hc; c.w = w; c.alt = h;
    return true;
}

// desenho de um retângulo com textura por cima da imagem (o cursor)
static const char SHADER[] =
    "cbuffer c : register(b0) { float4 r; };\n"
    "struct P { float4 p : SV_Position; float2 t : TEXCOORD; };\n"
    "P vs(uint i : SV_VertexID) { float2 u = float2(i & 1, i >> 1); P o; o.p = float4(lerp(r.x, r.z, u.x), lerp(r.y, r.w, u.y), 0, 1); o.t = u; return o; }\n"
    "Texture2D tx : register(t0); SamplerState sm : register(s0);\n"
    "float4 ps(P i) : SV_Target { return tx.Sample(sm, i.t); }\n";
struct Desenho {
    winrt::com_ptr<ID3D11VertexShader> vs; winrt::com_ptr<ID3D11PixelShader> ps; winrt::com_ptr<ID3D11Buffer> cb;
    winrt::com_ptr<ID3D11BlendState> mistura; winrt::com_ptr<ID3D11SamplerState> amostra; winrt::com_ptr<ID3D11RenderTargetView> rtv;
};
static bool preparaDesenho(ID3D11Device *dev, ID3D11Texture2D *bb, Desenho &d) {
    winrt::com_ptr<ID3DBlob> bvs, bps;
    if (FAILED(D3DCompile(SHADER, sizeof SHADER - 1, "niw", nullptr, nullptr, "vs", "vs_4_0", 0, 0, bvs.put(), nullptr)) ||
        FAILED(D3DCompile(SHADER, sizeof SHADER - 1, "niw", nullptr, nullptr, "ps", "ps_4_0", 0, 0, bps.put(), nullptr))) return false;
    dev->CreateVertexShader(bvs->GetBufferPointer(), bvs->GetBufferSize(), nullptr, d.vs.put());
    dev->CreatePixelShader(bps->GetBufferPointer(), bps->GetBufferSize(), nullptr, d.ps.put());
    D3D11_BUFFER_DESC bd = {}; bd.ByteWidth = 16; bd.Usage = D3D11_USAGE_DEFAULT; bd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    dev->CreateBuffer(&bd, nullptr, d.cb.put());
    D3D11_BLEND_DESC bl = {}; auto &rt = bl.RenderTarget[0];
    rt.BlendEnable = TRUE; rt.SrcBlend = D3D11_BLEND_ONE; rt.DestBlend = D3D11_BLEND_INV_SRC_ALPHA; rt.BlendOp = D3D11_BLEND_OP_ADD;
    rt.SrcBlendAlpha = D3D11_BLEND_ONE; rt.DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA; rt.BlendOpAlpha = D3D11_BLEND_OP_ADD; rt.RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
    dev->CreateBlendState(&bl, d.mistura.put());
    D3D11_SAMPLER_DESC sm = {}; sm.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR; sm.AddressU = sm.AddressV = sm.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP; sm.MaxLOD = D3D11_FLOAT32_MAX;
    dev->CreateSamplerState(&sm, d.amostra.put());
    return SUCCEEDED(dev->CreateRenderTargetView(bb, nullptr, d.rtv.put()));
}
// retângulo (x0,y0)-(x1,y1) em pixels da tela com a textura; mistura = transparência (cursor)
static void desenhaTextura(ID3D11DeviceContext *ctx, Desenho &d, ID3D11ShaderResourceView *srv, float x0, float y0, float x1, float y1, UINT sw, UINT sh, bool mistura) {
    float r[4] = { x0 / sw * 2 - 1, 1 - y0 / sh * 2, x1 / sw * 2 - 1, 1 - y1 / sh * 2 };
    ctx->UpdateSubresource(d.cb.get(), 0, nullptr, r, 0, 0);
    D3D11_VIEWPORT vp = { 0, 0, (float)sw, (float)sh, 0, 1 };
    ID3D11RenderTargetView *rtv = d.rtv.get(); ID3D11Buffer *cb = d.cb.get(); ID3D11SamplerState *sm = d.amostra.get();
    ctx->OMSetRenderTargets(1, &rtv, nullptr); ctx->OMSetBlendState(mistura ? d.mistura.get() : nullptr, nullptr, 0xFFFFFFFF);
    ctx->RSSetViewports(1, &vp); ctx->IASetInputLayout(nullptr); ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
    ctx->VSSetShader(d.vs.get(), nullptr, 0); ctx->VSSetConstantBuffers(0, 1, &cb);
    ctx->PSSetShader(d.ps.get(), nullptr, 0); ctx->PSSetShaderResources(0, 1, &srv); ctx->PSSetSamplers(0, 1, &sm);
    ctx->Draw(4, 0);
    ID3D11ShaderResourceView *nenhum = nullptr; ctx->PSSetShaderResources(0, 1, &nenhum);
    ID3D11RenderTargetView *nada = nullptr; ctx->OMSetRenderTargets(1, &nada, nullptr);
}
static void desenhaCursor(ID3D11DeviceContext *ctx, Desenho &d, CursorTex &c, float x, float y, UINT sw, UINT sh) {
    float x0 = x - c.hx, y0 = y - c.hy;
    desenhaTextura(ctx, d, c.srv.get(), x0, y0, x0 + c.w, y0 + c.alt, sw, sh, true);
}

#include "rede.h"

// o cursor de verdade é escondido e preso enquanto a imagem aumentada está na tela; sempre devolvido ao sair
static bool g_cursorEscondido, g_cursorPreso;
// velocidade do ponteiro (1 a 20) reduzida na proporção do aumento: o cursor desenhado anda como antes.
// Só na memória do Windows (não grava a configuração); a original fica num arquivo para o --restaura.
static int g_velOriginal;
static std::wstring arqVelocidade() { wchar_t t[MAX_PATH]; GetTempPathW(MAX_PATH, t); return std::wstring(t) + L"niwescala-velocidade.txt"; }
static void reduzVelocidade(double k) {
    if (g_velOriginal || k <= 1.05) return;
    int v = 0; if (!SystemParametersInfoW(SPI_GETMOUSESPEED, 0, &v, 0) || v <= 0) return;
    int nova = std::max(1, (int)(v / k + 0.5));
    if (nova == v) return;
    FILE *f = nullptr; if (!_wfopen_s(&f, arqVelocidade().c_str(), L"w") && f) { fprintf(f, "%d", v); fclose(f); }
    if (SystemParametersInfoW(SPI_SETMOUSESPEED, 0, (PVOID)(INT_PTR)nova, 0)) g_velOriginal = v;
}
static void devolveVelocidade() {
    if (!g_velOriginal) return;
    SystemParametersInfoW(SPI_SETMOUSESPEED, 0, (PVOID)(INT_PTR)g_velOriginal, 0);
    g_velOriginal = 0; DeleteFileW(arqVelocidade().c_str());
}
static void soltaCursor() {
    if (g_cursorEscondido) { MagShowSystemCursor(TRUE); g_cursorEscondido = false; }
    if (g_cursorPreso) { ClipCursor(nullptr); g_cursorPreso = false; }
    devolveVelocidade();
}
static LONG WINAPI aoTravar(EXCEPTION_POINTERS *) { soltaCursor(); return EXCEPTION_CONTINUE_SEARCH; }
static BOOL WINAPI aoFechar(DWORD) { soltaCursor(); return FALSE; }

// ---------------------------------------------------------------- principal
int wmain(int argc, wchar_t **argv) {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    DWORD pid = 0; HWND jogo = nullptr; std::wstring modo = L"ia", foto; RECT saidaTeste = {}; bool temSaida = false; int segundos = 0;
    POINT cursorTeste = { -1, -1 }; std::wstring nivelRede; int bancada = 1; // --rede leve|forte|maior e --bancada N (testes)
    // --restaura: devolve o cursor do sistema (usado pelo launcher se o Niw Escala fechar de um jeito errado)
    if (argc > 1 && !wcscmp(argv[1], L"--restaura")) { MagInitialize(); MagShowSystemCursor(TRUE); ClipCursor(nullptr); MagUninitialize();
        FILE *f = nullptr; int v = 0; if (!_wfopen_s(&f, arqVelocidade().c_str(), L"r") && f) { if (fscanf_s(f, "%d", &v) == 1 && v > 0) SystemParametersInfoW(SPI_SETMOUSESPEED, 0, (PVOID)(INT_PTR)v, 0); fclose(f); DeleteFileW(arqVelocidade().c_str()); }
        return 0; }
    for (int i = 1; i < argc; i++) {
        std::wstring a = argv[i]; const wchar_t *v = i + 1 < argc ? argv[i + 1] : L"";
        if (a == L"--pid") { pid = wcstoul(v, nullptr, 10); i++; }
        else if (a == L"--hwnd") { jogo = (HWND)(ULONG_PTR)wcstoull(v, nullptr, 0); i++; }
        else if (a == L"--modo") { modo = v; i++; }
        else if (a == L"--log") { _wfopen_s(&g_log, v, L"ab"); i++; }
        else if (a == L"--foto") { foto = v; i++; }
        else if (a == L"--segundos") { segundos = _wtoi(v); i++; }
        else if (a == L"--rede") { nivelRede = v; i++; }
        else if (a == L"--bancada") { bancada = std::max(1, _wtoi(v)); i++; }
        else if (a == L"--cursor-teste") { swscanf_s(v, L"%ld,%ld", &cursorTeste.x, &cursorTeste.y); i++; }
        else if (a == L"--saida") { int x, y, w, h; if (swscanf_s(v, L"%d,%d,%d,%d", &x, &y, &w, &h) == 4) { saidaTeste = { x, y, x + w, y + h }; temSaida = true; } i++; }
    }
    // a janela do jogo pode demorar a aparecer
    for (int t = 0; !jogo && pid && t < 600; t++) {
        Busca b = { pid, nullptr, 0 }; EnumWindows(achaJanela, (LPARAM)&b);
        RECT c; if (b.melhor && GetClientRect(b.melhor, &c) && c.right >= 320 && c.bottom >= 200) jogo = b.melhor;
        else Sleep(500);
    }
    if (!jogo || !IsWindow(jogo)) { logf_("janela do jogo não encontrada"); return 2; }
    if (!pid) GetWindowThreadProcessId(jogo, &pid);
    wchar_t nomeEv[64]; swprintf_s(nomeEv, L"Local\\NiwEscalaParar-%lu", pid);
    HANDLE parar = CreateEventW(nullptr, TRUE, FALSE, nomeEv);
    // aberto pelo launcher com a entrada ligada a ele: quando o launcher fecha a entrada (ou cai), para
    if (GetFileType(GetStdHandle(STD_INPUT_HANDLE)) == FILE_TYPE_PIPE) {
        HANDLE t = CreateThread(nullptr, 0, [](LPVOID ev) -> DWORD {
            char b[64]; DWORD n;
            while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), b, sizeof b, &n, nullptr) && n) {}
            SetEvent((HANDLE)ev); return 0;
        }, parar, 0, nullptr);
        if (t) CloseHandle(t);
    }
    // nos testes (--saida) o mouse de verdade nunca é tocado
    bool mexeMouse = !temSaida;
    if (mexeMouse) { MagInitialize(); SetUnhandledExceptionFilter(aoTravar); SetConsoleCtrlHandler(aoFechar, TRUE); atexit(soltaCursor); }

    // placa: a da NVIDIA para a IA; senão a padrão
    winrt::com_ptr<IDXGIFactory1> fab; CreateDXGIFactory1(IID_PPV_ARGS(fab.put()));
    winrt::com_ptr<IDXGIAdapter1> placa;
    if (modo == L"ia" || modo == L"intel") {
        UINT fab_ = modo == L"ia" ? 0x10DE : 0x8086;
        winrt::com_ptr<IDXGIAdapter1> a;
        for (UINT i = 0; fab->EnumAdapters1(i, a.put()) != DXGI_ERROR_NOT_FOUND; i++) { DXGI_ADAPTER_DESC1 d; a->GetDesc1(&d); if (d.VendorId == fab_) { placa = a; break; } a = nullptr; }
        if (!placa) { logf_("placa da IA não encontrada: modo rede"); modo = L"rede"; }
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

    Escala e; e.ia = modo == L"ia"; e.intel = modo == L"intel";
    // rede neural: versão leve em placa integrada (pouca memória própria)
    Rede rede; bool usaRede = modo == L"rede";
    winrt::com_ptr<ID3D11Query> tqd, tq[2]; bool medindo = false; double msRede = 0; int nMs = 0; // tempo da rede na placa
    double msAuto = 0; int nAuto = 0; int aquecimento = 120; bool redeAuto = nivelRede.empty(); // escolha adaptativa: desce de nível se a rede pesar demais
    if (usaRede) {
        DXGI_ADAPTER_DESC dd2 = {}; da->GetDesc(&dd2);
        // automático: integrada (pouca memória própria) usa a leve; dedicada, a maior
        if (nivelRede.empty()) nivelRede = dd2.DedicatedVideoMemory < (512ull << 20) ? L"leve" : L"maior";
        const PesosRede *pr = nivelRede == L"leve" ? &REDE_LEVE : nivelRede == L"forte" ? &REDE_FORTE : &REDE_MAIOR;
        if (!preparaRede(dev.get(), rede, pr)) { logf_("rede neural não preparada: modo comum"); usaRede = false; modo = L"comum"; }
        else logf_("rede neural %ls (%d canais) na placa %ls", nivelRede.c_str(), rede.pr->canais, dd2.Description);
    }
    dev.as(e.vd); ctx.as(e.vc);
    winrt::com_ptr<ID3D11Texture2D> ent; // área da janela do jogo, sem as bordas
    Desenho des; bool temDesenho = preparaDesenho(dev.get(), bb.get(), des);
    CursorTex cur; HCURSOR cursorRuim = nullptr; /* último cursor que não converteu: não tenta de novo */ RECT dest = {}; double kEsc = 1; bool visivel = true;
    ULONGLONG inicio = GetTickCount64(); int quadros = 0; bool fotoFeita = false;
    ULONGLONG ultimoResumo = inicio; int quadrosResumo = 0;
    for (;;) {
        MSG msg; while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&msg);
        if (!IsWindow(jogo)) { logf_("o jogo fechou"); break; }
        if (WaitForSingleObject(parar, 0) == WAIT_OBJECT_0) { logf_("parado pelo launcher"); break; }
        if (segundos && GetTickCount64() - inicio > (ULONGLONG)segundos * 1000) break;
        // só aparece com o jogo na frente (Alt+Tab para outra coisa: some e devolve o mouse)
        if (mexeMouse) {
            DWORD fp = 0; GetWindowThreadProcessId(GetForegroundWindow(), &fp);
            bool frente = fp == pid;
            if (frente != visivel) {
                visivel = frente;
                if (frente) { ShowWindow(saida, SW_SHOWNOACTIVATE); SetWindowPos(saida, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
                else { ShowWindow(saida, SW_HIDE); soltaCursor(); }
                logf_("jogo %s", frente ? "na frente: imagem aumentada" : "fora da frente: imagem aumentada escondida");
            }
            if (!visivel) { Sleep(50); continue; }
        }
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
            dest = { (LONG)(sw - dw) / 2, (LONG)(sh - dh) / 2, (LONG)(sw - dw) / 2 + dw, (LONG)(sh - dh) / 2 + dh }; kEsc = k;
            if (usaRede) { if (!tamanhoRede(dev.get(), rede, ent.get(), ew, eh)) { logf_("rede neural: sem memória para %ux%u", ew, eh); return 6; } e.ew = ew; e.eh = eh; }
            else if (!preparaEscala(e, dev.get(), ent.get(), bb.get(), ew, eh, sw, sh, dest)) { logf_("o processador de vídeo recusou %ux%u -> %ux%u", ew, eh, sw, sh); return 6; }
            logf_("jogo %ux%u aumentado para %ldx%ld (%.2fx)", ew, eh, dw, dh, k);
        }
        D3D11_BOX caixa = { cx, cy, 0, cx + ew, cy + eh, 1 };
        ctx->CopySubresourceRegion(ent.get(), 0, 0, 0, 0, tex.get(), 0, &caixa);
        q.Close();
        }
        if (usaRede) {
            // rede: aumenta 2x e desenha no tamanho final (faixas pretas em volta)
            if (!tq[0]) {
                D3D11_QUERY_DESC qd = { D3D11_QUERY_TIMESTAMP_DISJOINT, 0 }; dev->CreateQuery(&qd, tqd.put());
                qd.Query = D3D11_QUERY_TIMESTAMP; dev->CreateQuery(&qd, tq[0].put()); dev->CreateQuery(&qd, tq[1].put());
            }
            bool mede = tqd && !medindo;
            if (mede) { ctx->Begin(tqd.get()); ctx->End(tq[0].get()); }
            for (int b = 0; b < bancada; b++) rodaRede(ctx.get(), rede); // --bancada N: carga de jogo (a placa sobe o clock)
            if (mede) { ctx->End(tq[1].get()); ctx->End(tqd.get()); medindo = true; }
            if (medindo) {
                D3D11_QUERY_DATA_TIMESTAMP_DISJOINT dj; UINT64 a = 0, b = 0;
                if (ctx->GetData(tqd.get(), &dj, sizeof dj, D3D11_ASYNC_GETDATA_DONOTFLUSH) == S_OK && ctx->GetData(tq[0].get(), &a, sizeof a, 0) == S_OK && ctx->GetData(tq[1].get(), &b, sizeof b, 0) == S_OK) {
                    if (!dj.Disjoint && dj.Frequency) {
                        double ms = (double)(b - a) * 1000.0 / dj.Frequency / bancada;
                        msRede += ms * bancada; nMs++;
                        // a cada 90 medições: acima de 3,5 ms por quadro, troca por uma rede mais leve
                        // as primeiras medições contam a subida de clock da placa: ignora
                        if (aquecimento > 0) aquecimento--; else msAuto += ms;
                        if (redeAuto && aquecimento <= 0 && ++nAuto >= 90) {
                            double media = msAuto / nAuto; msAuto = 0; nAuto = 0;
                            const PesosRede *menor = rede.pr == &REDE_MAIOR ? &REDE_FORTE : rede.pr == &REDE_FORTE ? &REDE_LEVE : nullptr;
                            if (media > 3.5 && menor) {
                                // monta a rede nova à parte: se falhar, a atual continua inteira
                                Rede nova;
                                if (preparaRede(dev.get(), nova, menor) && tamanhoRede(dev.get(), nova, ent.get(), e.ew, e.eh)) {
                                    rede = std::move(nova);
                                    logf_("rede neural: %.2f ms por quadro é pesado para esta placa; trocando pela de %d canais", media, rede.pr->canais);
                                    medindo = false; continue;
                                }
                                logf_("rede neural: não consegui trocar pela rede menor; mantendo a atual");
                                redeAuto = false; // não tenta de novo
                            }
                        }
                    }
                    medindo = false;
                }
            }
            float preto[4] = { 0, 0, 0, 1 }; ctx->ClearRenderTargetView(des.rtv.get(), preto);
            desenhaTextura(ctx.get(), des, rede.saidaSrv.get(), (float)dest.left, (float)dest.top, (float)dest.right, (float)dest.bottom, sw, sh, false);
        } else {
            D3D11_VIDEO_PROCESSOR_STREAM st = {}; st.Enable = TRUE; st.pInputSurface = e.vi.get();
            e.vc->VideoProcessorBlt(e.vp.get(), e.vo.get(), quadros, 1, &st);
        }
        // cursor: posição dentro do jogo levada para a imagem aumentada
        if (temDesenho && ent) {
            POINT o = { 0, 0 }; ClientToScreen(jogo, &o);
            RECT cli; GetClientRect(jogo, &cli);
            CURSORINFO ci = { sizeof ci }; bool mostra = false; POINT pt = {};
            if (!mexeMouse && cursorTeste.x >= 0) { ci.hCursor = LoadCursorW(nullptr, (LPCWSTR)IDC_ARROW); pt = { o.x + cursorTeste.x, o.y + cursorTeste.y }; mostra = true; }
            else if (mexeMouse && GetCursorInfo(&ci) && (ci.flags & CURSOR_SHOWING) && ci.hCursor) {
                pt = ci.ptScreenPos; mostra = true;
                // prende na área do jogo (se o jogo já não prendeu numa área menor dentro dela)
                RECT area = { o.x, o.y, o.x + cli.right, o.y + cli.bottom }, atual;
                GetClipCursor(&atual);
                if (atual.left < area.left || atual.top < area.top || atual.right > area.right || atual.bottom > area.bottom) { ClipCursor(&area); g_cursorPreso = true; }
                if (!g_cursorEscondido && MagShowSystemCursor(FALSE)) g_cursorEscondido = true;
                reduzVelocidade(kEsc);
            }
            if (mostra && ci.hCursor != cursorRuim) {
                if (cur.h == ci.hCursor || fazCursor(dev.get(), ci.hCursor, cur))
                    desenhaCursor(ctx.get(), des, cur, (float)(dest.left + (pt.x - o.x) * kEsc), (float)(dest.top + (pt.y - o.y) * kEsc), sw, sh);
                else cursorRuim = ci.hCursor;
            }
        }
        quadros++; quadrosResumo++;
        // a IA leva alguns quadros para entrar
        if (!foto.empty() && !fotoFeita && quadros >= 60) { salvaPng(dev.get(), ctx.get(), bb.get(), foto.c_str()); fotoFeita = true; }
        sc->Present(1, 0);
        if (GetTickCount64() - ultimoResumo > 10000) {
            logf_("%.1f quadros por segundo na saída", quadrosResumo * 1000.0 / (GetTickCount64() - ultimoResumo));
            if (nMs) { logf_("rede neural: %.2f ms por quadro na placa", msRede / nMs / bancada); msRede = 0; nMs = 0; }
            ultimoResumo = GetTickCount64(); quadrosResumo = 0;
        }
    }
    soltaCursor();
    sessao.Close(); pool.Close();
    DestroyWindow(saida);
    logf_("fim (%d quadros)", quadros);
    return 0;
}
