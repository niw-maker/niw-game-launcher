// Niw Input — overlay do launcher desenhado dentro do jogo (contador de FPS).
//
// Troca, na tabela de funções (vtable) da troca de quadros da DXGI, o Present e o Present1. Isso vale para
// Direct3D 10, 11 e 12, em janela, sem borda e em tela cheia exclusiva (o desenho entra no próprio quadro
// do jogo, antes de ele ir para a tela). Desenha com Direct3D 11; no Direct3D 12, pela ponte D3D11On12.
// Atalho: Shift+F2 mostra/esconde. Qualquer erro desliga o overlay; o jogo segue normal.
// Variáveis: NIWINPUT_OVERLAY (0 = não instala), NIWINPUT_FPS (1 = começa visível), NIWINPUT_FPS_POS
// (0 sup. esquerdo, 1 sup. direito, 2 inf. esquerdo, 3 inf. direito), NIWINPUT_OVERLAY_FOTO (teste: salva
// um quadro já com o overlay neste .bmp). Incluído por niwinput.c.
#define COBJMACROS
#include <d3d11_1.h>
#include <d3d12.h>
#include <d3d11on12.h>
#include <dxgi1_4.h>

static int opt_overlay = 1, opt_fps, opt_fpsPos;
static volatile LONG g_fpsVisivel;
static WCHAR g_foto[MAX_PATH];

typedef HRESULT(STDMETHODCALLTYPE *PPresent)(IDXGISwapChain *, UINT, UINT);
typedef HRESULT(STDMETHODCALLTYPE *PPresent1)(IDXGISwapChain1 *, UINT, UINT, const DXGI_PRESENT_PARAMETERS *);
typedef HRESULT(WINAPI *PD3D11CreateDeviceAndSwapChain)(IDXGIAdapter *, D3D_DRIVER_TYPE, HMODULE, UINT, const D3D_FEATURE_LEVEL *, UINT, UINT, const DXGI_SWAP_CHAIN_DESC *, IDXGISwapChain **, ID3D11Device **, D3D_FEATURE_LEVEL *, ID3D11DeviceContext **);
typedef HRESULT(WINAPI *PD3D11On12CreateDevice)(IUnknown *, UINT, const D3D_FEATURE_LEVEL *, UINT, IUnknown *const *, UINT, UINT, ID3D11Device **, ID3D11DeviceContext **, D3D_FEATURE_LEVEL *);
typedef HRESULT(WINAPI *PD3D12CreateDevice)(IUnknown *, D3D_FEATURE_LEVEL, REFIID, void **);
typedef HRESULT(WINAPI *PCreateDXGIFactory1)(REFIID, void **);
typedef HRESULT(WINAPI *PD3DCompile)(LPCVOID, SIZE_T, LPCSTR, const void *, void *, LPCSTR, LPCSTR, UINT, UINT, ID3DBlob **, ID3DBlob **);

// uma por vtable trocada (a da troca de quadros do D3D11 e a do D3D12 podem ser diferentes)
typedef struct { void **vt; PPresent pres; PPresent1 pres1; } TabelaVt;
static TabelaVt g_tab[4];
static volatile LONG g_nTab;

// ---------------------------------------------------------------- contagem de quadros
static LARGE_INTEGER g_freq, g_t0;
static int g_quadros, g_quadrosTotal;
static float g_fps, g_ms;

static void contaQuadro(void) {
    LARGE_INTEGER t; QueryPerformanceCounter(&t);
    if (!g_freq.QuadPart) { QueryPerformanceFrequency(&g_freq); g_t0 = t; }
    g_quadros++; g_quadrosTotal++;
    double dt = (double)(t.QuadPart - g_t0.QuadPart) / (double)g_freq.QuadPart;
    if (dt >= 0.5) { g_fps = (float)(g_quadros / dt); g_ms = (float)(dt * 1000.0 / g_quadros); g_quadros = 0; g_t0 = t; }
}

// Shift+F2, só com o jogo em primeiro plano
static void confereAtalho(void) {
    static int antes;
    int agora = (GetAsyncKeyState(VK_SHIFT) & 0x8000) && (GetAsyncKeyState(VK_F2) & 0x8000);
    if (agora && !antes) {
        DWORD pid = 0; GetWindowThreadProcessId(GetForegroundWindow(), &pid);
        if (pid == GetCurrentProcessId()) {
            LONG v = !g_fpsVisivel; InterlockedExchange(&g_fpsVisivel, v);
            logf_("overlay: contador de FPS %s (Shift+F2)", v ? "ligado" : "desligado");
        }
    }
    antes = agora;
}

// ---------------------------------------------------------------- letras (desenhadas pelo GDI numa textura)
#define ATLAS_W 512
#define ATLAS_H 64
typedef struct { float u0, u1, larg; } Glifo;
static Glifo g_gl[128];
static float g_altLetra, g_uBranco, g_vBranco;

static BYTE *criaAtlas(void) {
    HDC dc = CreateCompatibleDC(NULL);
    BITMAPINFO bi; memset(&bi, 0, sizeof bi);
    bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER); bi.bmiHeader.biWidth = ATLAS_W; bi.bmiHeader.biHeight = -ATLAS_H;
    bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32;
    void *bits = NULL;
    HBITMAP bmp = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
    if (!bmp) { DeleteDC(dc); return NULL; }
    HGDIOBJ velhoBmp = SelectObject(dc, bmp);
    HFONT f = CreateFontW(-36, 0, 0, 0, FW_BOLD, 0, 0, 0, DEFAULT_CHARSET, 0, 0, ANTIALIASED_QUALITY, 0, L"Segoe UI");
    HGDIOBJ velhaFonte = SelectObject(dc, f);
    SetTextColor(dc, RGB(255, 255, 255)); SetBkMode(dc, TRANSPARENT);
    TEXTMETRICW tm; GetTextMetricsW(dc, &tm);
    g_altLetra = (float)tm.tmHeight;
    const char *letras = "0123456789. FPSms-";
    int x = 2;
    for (const char *c = letras; *c; c++) {
        SIZE s; GetTextExtentPoint32A(dc, c, 1, &s);
        TextOutA(dc, x, 2, c, 1);
        g_gl[(int)*c].u0 = (float)x / ATLAS_W; g_gl[(int)*c].u1 = (float)(x + s.cx) / ATLAS_W; g_gl[(int)*c].larg = (float)s.cx;
        x += s.cx + 4;
    }
    // quadradinho branco: fundo das caixas
    RECT r = { x, 2, x + 8, 10 }; FillRect(dc, &r, (HBRUSH)GetStockObject(WHITE_BRUSH));
    g_uBranco = (x + 4.0f) / ATLAS_W; g_vBranco = 6.0f / ATLAS_H;
    GdiFlush();
    BYTE *rgba = (BYTE *)malloc(ATLAS_W * ATLAS_H * 4);
    if (rgba) {
        const BYTE *src = (const BYTE *)bits;
        for (int i = 0; i < ATLAS_W * ATLAS_H; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 255; rgba[i * 4 + 3] = src[i * 4 + 1]; }
    }
    SelectObject(dc, velhaFonte); SelectObject(dc, velhoBmp);
    DeleteObject(f); DeleteObject(bmp); DeleteDC(dc);
    return rgba;
}

// o atlas é feito uma vez e reaproveitado (Direct3D 9/11/12 e OpenGL)
static BYTE *g_atlas;
static BYTE *pegaAtlas(void) { if (!g_atlas) g_atlas = criaAtlas(); return g_atlas; }

// ---------------------------------------------------------------- recursos de desenho
typedef struct { float x, y, u, v, r, g, b, a; } Vertice;
#define MAX_VERT (6 * 64)

typedef struct {
    ID3D11Device *dev;
    ID3D11DeviceContext *ctx;
    ID3D11DeviceContext1 *ctx1;           // caminho D3D11: troca o estado inteiro do jogo pelo nosso e volta
    ID3DDeviceContextState *estado;
    ID3D12CommandQueue *fila;             // caminho D3D12
    ID3D11On12Device *on12;
    ID3D11VertexShader *vs; ID3D11PixelShader *ps; ID3D11InputLayout *il; ID3D11Buffer *vb;
    ID3D11ShaderResourceView *srv; ID3D11SamplerState *amostra; ID3D11BlendState *mistura; ID3D11RasterizerState *rast;
} Desenho;
static Desenho g_d;
static void *g_devAtual; // ponteiro do dispositivo (D3D11) ou da fila (D3D12) para o qual os recursos foram criados
static int g_falhas;
static int g_fotoFeita;

#define SOLTA(p) do { if (p) { (p)->lpVtbl->Release(p); (p) = NULL; } } while (0)

static void soltaRecursos(void) {
    SOLTA(g_d.vs); SOLTA(g_d.ps); SOLTA(g_d.il); SOLTA(g_d.vb); SOLTA(g_d.srv); SOLTA(g_d.amostra); SOLTA(g_d.mistura); SOLTA(g_d.rast);
    SOLTA(g_d.estado); SOLTA(g_d.ctx1); SOLTA(g_d.on12); SOLTA(g_d.ctx); SOLTA(g_d.dev); SOLTA(g_d.fila);
    g_devAtual = NULL;
}

static const char SHADER[] =
    "struct V { float2 p : POSITION; float2 t : TEXCOORD; float4 c : COLOR; };\n"
    "struct P { float4 p : SV_Position; float2 t : TEXCOORD; float4 c : COLOR; };\n"
    "P vs(V v) { P o; o.p = float4(v.p, 0, 1); o.t = v.t; o.c = v.c; return o; }\n"
    "Texture2D tx : register(t0); SamplerState sm : register(s0);\n"
    "float4 ps(P i) : SV_Target { return tx.Sample(sm, i.t) * i.c; }\n";

static int criaRecursos(void) {
    static PD3DCompile compila;
    if (!compila) { HMODULE c = LoadLibraryW(L"d3dcompiler_47.dll"); if (c) compila = (PD3DCompile)GetProcAddress(c, "D3DCompile"); }
    if (!compila) { logf_("overlay: d3dcompiler_47.dll não encontrada"); return 0; }
    ID3DBlob *bvs = NULL, *bps = NULL, *err = NULL;
    if (FAILED(compila(SHADER, sizeof SHADER - 1, "niw", NULL, NULL, "vs", "vs_4_0", 0, 0, &bvs, &err)) ||
        FAILED(compila(SHADER, sizeof SHADER - 1, "niw", NULL, NULL, "ps", "ps_4_0", 0, 0, &bps, &err))) {
        SOLTA(err); SOLTA(bvs); return 0;
    }
    ID3D11Device *d = g_d.dev;
    int ok = SUCCEEDED(ID3D11Device_CreateVertexShader(d, ID3D10Blob_GetBufferPointer(bvs), ID3D10Blob_GetBufferSize(bvs), NULL, &g_d.vs)) &&
             SUCCEEDED(ID3D11Device_CreatePixelShader(d, ID3D10Blob_GetBufferPointer(bps), ID3D10Blob_GetBufferSize(bps), NULL, &g_d.ps));
    D3D11_INPUT_ELEMENT_DESC el[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32_FLOAT, 0, 0, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "TEXCOORD", 0, DXGI_FORMAT_R32G32_FLOAT, 0, 8, D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "COLOR", 0, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, 16, D3D11_INPUT_PER_VERTEX_DATA, 0 },
    };
    ok = ok && SUCCEEDED(ID3D11Device_CreateInputLayout(d, el, 3, ID3D10Blob_GetBufferPointer(bvs), ID3D10Blob_GetBufferSize(bvs), &g_d.il));
    SOLTA(bvs); SOLTA(bps);
    D3D11_BUFFER_DESC bd; memset(&bd, 0, sizeof bd);
    bd.ByteWidth = sizeof(Vertice) * MAX_VERT; bd.Usage = D3D11_USAGE_DYNAMIC; bd.BindFlags = D3D11_BIND_VERTEX_BUFFER; bd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    ok = ok && SUCCEEDED(ID3D11Device_CreateBuffer(d, &bd, NULL, &g_d.vb));
    BYTE *atlas = ok ? pegaAtlas() : NULL;
    if (atlas) {
        D3D11_TEXTURE2D_DESC td; memset(&td, 0, sizeof td);
        td.Width = ATLAS_W; td.Height = ATLAS_H; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        td.SampleDesc.Count = 1; td.Usage = D3D11_USAGE_IMMUTABLE; td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA sd = { atlas, ATLAS_W * 4, 0 };
        ID3D11Texture2D *tex = NULL;
        ok = SUCCEEDED(ID3D11Device_CreateTexture2D(d, &td, &sd, &tex)) && SUCCEEDED(ID3D11Device_CreateShaderResourceView(d, (ID3D11Resource *)tex, NULL, &g_d.srv));
        SOLTA(tex);
    } else ok = 0;
    D3D11_SAMPLER_DESC sm; memset(&sm, 0, sizeof sm);
    sm.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR; sm.AddressU = sm.AddressV = sm.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP; sm.MaxLOD = D3D11_FLOAT32_MAX;
    ok = ok && SUCCEEDED(ID3D11Device_CreateSamplerState(d, &sm, &g_d.amostra));
    D3D11_BLEND_DESC bl; memset(&bl, 0, sizeof bl);
    bl.RenderTarget[0].BlendEnable = TRUE;
    bl.RenderTarget[0].SrcBlend = D3D11_BLEND_SRC_ALPHA; bl.RenderTarget[0].DestBlend = D3D11_BLEND_INV_SRC_ALPHA; bl.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
    bl.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE; bl.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_INV_SRC_ALPHA; bl.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
    bl.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
    ok = ok && SUCCEEDED(ID3D11Device_CreateBlendState(d, &bl, &g_d.mistura));
    D3D11_RASTERIZER_DESC rs; memset(&rs, 0, sizeof rs);
    rs.FillMode = D3D11_FILL_SOLID; rs.CullMode = D3D11_CULL_NONE; rs.DepthClipEnable = TRUE;
    ok = ok && SUCCEEDED(ID3D11Device_CreateRasterizerState(d, &rs, &g_d.rast));
    return ok;
}

// ---------------------------------------------------------------- texto
static int g_nv;
static Vertice g_v[MAX_VERT];

static void quad(float x0, float y0, float x1, float y1, float u0, float v0, float u1, float v1, const float *c, float W, float H) {
    if (g_nv + 6 > MAX_VERT) return;
    float X0 = x0 / W * 2 - 1, X1 = x1 / W * 2 - 1, Y0 = 1 - y0 / H * 2, Y1 = 1 - y1 / H * 2;
    Vertice q[6] = {
        { X0, Y0, u0, v0, c[0], c[1], c[2], c[3] }, { X1, Y0, u1, v0, c[0], c[1], c[2], c[3] }, { X0, Y1, u0, v1, c[0], c[1], c[2], c[3] },
        { X1, Y0, u1, v0, c[0], c[1], c[2], c[3] }, { X1, Y1, u1, v1, c[0], c[1], c[2], c[3] }, { X0, Y1, u0, v1, c[0], c[1], c[2], c[3] },
    };
    memcpy(&g_v[g_nv], q, sizeof q); g_nv += 6;
}

static float largTexto(const char *s, float esc) { float w = 0; for (; *s; s++) w += g_gl[(int)(unsigned char)*s & 127].larg * esc; return w; }

static float texto(const char *s, float x, float y, float esc, const float *c, float W, float H) {
    float v1 = g_altLetra / ATLAS_H;
    for (; *s; s++) {
        Glifo *g = &g_gl[(int)(unsigned char)*s & 127];
        if (g->larg <= 0) continue;
        quad(x, y, x + g->larg * esc, y + g_altLetra * esc, g->u0, 2.0f / ATLAS_H, g->u1, v1 + 2.0f / ATLAS_H, c, W, H);
        x += g->larg * esc;
    }
    return x;
}

// monta em g_v (coordenadas -1..1) a caixa do contador para uma tela W x H (igual em todas as APIs)
static void montaContador(float W, float H) {
    float esc = H / 1620.0f; if (esc < 0.4f) esc = 0.4f;
    char num[16], ms[24];
    if (g_fps > 0) sprintf_s(num, sizeof num, "%d", (int)(g_fps + 0.5f)); else strcpy_s(num, sizeof num, "--");
    if (g_ms > 0) sprintf_s(ms, sizeof ms, "  %.1f ms", g_ms); else ms[0] = 0;
    static const float verde[4] = { 0.64f, 0.90f, 0.21f, 1 }, branco[4] = { 1, 1, 1, 1 }, cinza[4] = { 0.75f, 0.75f, 0.78f, 1 }, fundo[4] = { 0, 0, 0, 0.6f };
    float pad = 10 * esc, larg = largTexto(num, esc) + largTexto(" FPS", esc) + largTexto(ms, esc * 0.8f), alt = g_altLetra * esc;
    float margem = 12 * esc;
    float x = (opt_fpsPos & 1) ? W - margem - larg - 2 * pad : margem;
    float y = (opt_fpsPos & 2) ? H - margem - alt - 2 * pad : margem;
    g_nv = 0;
    quad(x, y, x + larg + 2 * pad, y + alt + 2 * pad, g_uBranco, g_vBranco, g_uBranco, g_vBranco, fundo, W, H);
    float cx = texto(num, x + pad, y + pad, esc, verde, W, H);
    cx = texto(" FPS", cx, y + pad, esc, branco, W, H);
    texto(ms, cx, y + pad + alt * 0.12f, esc * 0.8f, cinza, W, H);
}

// grava um .bmp de cima para baixo a partir de linhas BGRA (teste)
static void gravaBmp(const BYTE *px, int W, int H, int passo, int deBaixoPraCima, int trocaRB) {
    HANDLE f = CreateFileW(g_foto, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, 0, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    DWORD tam = W * H * 4, w;
    BITMAPFILEHEADER fh = { 0x4D42, sizeof fh + sizeof(BITMAPINFOHEADER) + tam, 0, 0, sizeof fh + sizeof(BITMAPINFOHEADER) };
    BITMAPINFOHEADER ih; memset(&ih, 0, sizeof ih);
    ih.biSize = sizeof ih; ih.biWidth = W; ih.biHeight = -H; ih.biPlanes = 1; ih.biBitCount = 32;
    WriteFile(f, &fh, sizeof fh, &w, NULL); WriteFile(f, &ih, sizeof ih, &w, NULL);
    BYTE *linha = (BYTE *)malloc(W * 4);
    for (int y = 0; linha && y < H; y++) {
        memcpy(linha, px + (deBaixoPraCima ? H - 1 - y : y) * passo, W * 4);
        if (trocaRB) for (int x = 0; x < W; x++) { BYTE t = linha[x * 4]; linha[x * 4] = linha[x * 4 + 2]; linha[x * 4 + 2] = t; }
        WriteFile(f, linha, W * 4, &w, NULL);
    }
    free(linha); CloseHandle(f);
    logf_("overlay: foto do quadro salva");
}

static DXGI_FORMAT formatoDeDesenho(DXGI_FORMAT f) {
    switch (f) {
    case DXGI_FORMAT_R8G8B8A8_TYPELESS: return DXGI_FORMAT_R8G8B8A8_UNORM;
    case DXGI_FORMAT_B8G8R8A8_TYPELESS: return DXGI_FORMAT_B8G8R8A8_UNORM;
    case DXGI_FORMAT_B8G8R8X8_TYPELESS: return DXGI_FORMAT_B8G8R8X8_UNORM;
    case DXGI_FORMAT_R10G10B10A2_TYPELESS: return DXGI_FORMAT_R10G10B10A2_UNORM;
    case DXGI_FORMAT_R16G16B16A16_TYPELESS: return DXGI_FORMAT_R16G16B16A16_FLOAT;
    default: return f;
    }
}

// teste: salva o quadro (já com o overlay) num .bmp
static void salvaFoto(ID3D11Texture2D *tex, const D3D11_TEXTURE2D_DESC *td) {
    int bgr = td->Format == DXGI_FORMAT_B8G8R8A8_UNORM || td->Format == DXGI_FORMAT_B8G8R8A8_UNORM_SRGB || td->Format == DXGI_FORMAT_B8G8R8A8_TYPELESS;
    int rgb = td->Format == DXGI_FORMAT_R8G8B8A8_UNORM || td->Format == DXGI_FORMAT_R8G8B8A8_UNORM_SRGB || td->Format == DXGI_FORMAT_R8G8B8A8_TYPELESS;
    if ((!bgr && !rgb) || td->SampleDesc.Count > 1) { logf_("overlay: foto não feita (formato %d)", td->Format); return; }
    D3D11_TEXTURE2D_DESC sd = *td;
    sd.Usage = D3D11_USAGE_STAGING; sd.BindFlags = 0; sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ; sd.MiscFlags = 0; sd.MipLevels = 1; sd.ArraySize = 1;
    ID3D11Texture2D *st = NULL;
    if (FAILED(ID3D11Device_CreateTexture2D(g_d.dev, &sd, NULL, &st))) return;
    ID3D11DeviceContext_CopyResource(g_d.ctx, (ID3D11Resource *)st, (ID3D11Resource *)tex);
    D3D11_MAPPED_SUBRESOURCE m;
    if (SUCCEEDED(ID3D11DeviceContext_Map(g_d.ctx, (ID3D11Resource *)st, 0, D3D11_MAP_READ, 0, &m))) {
        gravaBmp((const BYTE *)m.pData, td->Width, td->Height, m.RowPitch, 0, rgb);
        ID3D11DeviceContext_Unmap(g_d.ctx, (ID3D11Resource *)st, 0);
    }
    SOLTA(st);
}

// desenha o contador no quadro (textura da troca de quadros), com o contexto já preparado
static void desenhaEm(ID3D11Texture2D *tex) {
    D3D11_TEXTURE2D_DESC td; ID3D11Texture2D_GetDesc(tex, &td);
    D3D11_RENDER_TARGET_VIEW_DESC rd; memset(&rd, 0, sizeof rd);
    rd.Format = formatoDeDesenho(td.Format);
    rd.ViewDimension = td.SampleDesc.Count > 1 ? D3D11_RTV_DIMENSION_TEXTURE2DMS : D3D11_RTV_DIMENSION_TEXTURE2D;
    ID3D11RenderTargetView *rtv = NULL;
    if (FAILED(ID3D11Device_CreateRenderTargetView(g_d.dev, (ID3D11Resource *)tex, &rd, &rtv))) { g_falhas++; return; }
    float W = (float)td.Width, H = (float)td.Height;
    montaContador(W, H);
    D3D11_MAPPED_SUBRESOURCE m;
    if (SUCCEEDED(ID3D11DeviceContext_Map(g_d.ctx, (ID3D11Resource *)g_d.vb, 0, D3D11_MAP_WRITE_DISCARD, 0, &m))) {
        memcpy(m.pData, g_v, sizeof(Vertice) * g_nv);
        ID3D11DeviceContext_Unmap(g_d.ctx, (ID3D11Resource *)g_d.vb, 0);
        ID3D11DeviceContext *c = g_d.ctx;
        UINT passo = sizeof(Vertice), desl = 0;
        D3D11_VIEWPORT vp = { 0, 0, W, H, 0, 1 };
        float fator[4] = { 0 };
        ID3D11DeviceContext_IASetInputLayout(c, g_d.il);
        ID3D11DeviceContext_IASetVertexBuffers(c, 0, 1, &g_d.vb, &passo, &desl);
        ID3D11DeviceContext_IASetPrimitiveTopology(c, D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ID3D11DeviceContext_VSSetShader(c, g_d.vs, NULL, 0);
        ID3D11DeviceContext_PSSetShader(c, g_d.ps, NULL, 0);
        ID3D11DeviceContext_PSSetShaderResources(c, 0, 1, &g_d.srv);
        ID3D11DeviceContext_PSSetSamplers(c, 0, 1, &g_d.amostra);
        ID3D11DeviceContext_OMSetBlendState(c, g_d.mistura, fator, 0xFFFFFFFF);
        ID3D11DeviceContext_OMSetDepthStencilState(c, NULL, 0);
        ID3D11DeviceContext_RSSetState(c, g_d.rast);
        ID3D11DeviceContext_RSSetViewports(c, 1, &vp);
        ID3D11DeviceContext_OMSetRenderTargets(c, 1, &rtv, NULL);
        ID3D11DeviceContext_Draw(c, g_nv, 0);
        ID3D11DeviceContext_OMSetRenderTargets(c, 0, NULL, NULL);
    }
    SOLTA(rtv);
    if (g_foto[0] && !g_fotoFeita && g_quadrosTotal > 60 && g_fps > 0) { g_fotoFeita = 1; salvaFoto(tex, &td); }
}

// ---------------------------------------------------------------- caminhos D3D11 e D3D12
static void desenha11(IDXGISwapChain *sc, ID3D11Device *dev) {
    if (g_devAtual != dev) {
        soltaRecursos();
        g_d.dev = dev; ID3D11Device_AddRef(dev);
        ID3D11Device_GetImmediateContext(dev, &g_d.ctx);
        ID3D11Device1 *d1 = NULL;
        D3D_FEATURE_LEVEL nivel = ID3D11Device_GetFeatureLevel(dev);
        int ok = SUCCEEDED(ID3D11DeviceContext_QueryInterface(g_d.ctx, &IID_ID3D11DeviceContext1, (void **)&g_d.ctx1)) &&
                 SUCCEEDED(ID3D11Device_QueryInterface(dev, &IID_ID3D11Device1, (void **)&d1)) &&
                 SUCCEEDED(ID3D11Device1_CreateDeviceContextState(d1, 0, &nivel, 1, D3D11_SDK_VERSION, &IID_ID3D11Device, NULL, &g_d.estado));
        SOLTA(d1);
        // os recursos são criados com o nosso estado no lugar (nada do estado do jogo muda)
        ID3DDeviceContextState *velho = NULL;
        if (ok) ID3D11DeviceContext1_SwapDeviceContextState(g_d.ctx1, g_d.estado, &velho);
        ok = ok && criaRecursos();
        if (velho) { ID3D11DeviceContext1_SwapDeviceContextState(g_d.ctx1, velho, NULL); SOLTA(velho); }
        if (!ok) { logf_("overlay: não consegui preparar o desenho no Direct3D 11"); soltaRecursos(); g_falhas = 99; return; }
        g_devAtual = dev;
        logf_("overlay: desenhando no Direct3D 11");
    }
    ID3D11Texture2D *bb = NULL;
    if (FAILED(IDXGISwapChain_GetBuffer(sc, 0, &IID_ID3D11Texture2D, (void **)&bb))) return;
    ID3DDeviceContextState *velho = NULL;
    ID3D11DeviceContext1_SwapDeviceContextState(g_d.ctx1, g_d.estado, &velho);
    desenhaEm(bb);
    ID3D11DeviceContext1_SwapDeviceContextState(g_d.ctx1, velho, NULL);
    SOLTA(velho); SOLTA(bb);
}

static void desenha12(IDXGISwapChain *sc, ID3D12CommandQueue *fila) {
    if (g_devAtual != fila) {
        soltaRecursos();
        static PD3D11On12CreateDevice cria;
        if (!cria) { HMODULE m = LoadLibraryW(L"d3d11.dll"); if (m) cria = (PD3D11On12CreateDevice)GetProcAddress(m, "D3D11On12CreateDevice"); }
        ID3D12Device *d12 = NULL;
        int ok = cria && SUCCEEDED(ID3D12CommandQueue_GetDevice(fila, &IID_ID3D12Device, (void **)&d12)) &&
                 SUCCEEDED(cria((IUnknown *)d12, D3D11_CREATE_DEVICE_BGRA_SUPPORT, NULL, 0, (IUnknown *const *)&fila, 1, 0, &g_d.dev, &g_d.ctx, NULL)) &&
                 SUCCEEDED(ID3D11Device_QueryInterface(g_d.dev, &IID_ID3D11On12Device, (void **)&g_d.on12));
        SOLTA(d12);
        ok = ok && criaRecursos();
        if (!ok) { logf_("overlay: não consegui preparar o desenho no Direct3D 12"); soltaRecursos(); g_falhas = 99; return; }
        g_d.fila = fila; ID3D12CommandQueue_AddRef(fila);
        g_devAtual = fila;
        logf_("overlay: desenhando no Direct3D 12 (D3D11On12)");
    }
    IDXGISwapChain3 *sc3 = NULL;
    if (FAILED(IDXGISwapChain_QueryInterface(sc, &IID_IDXGISwapChain3, (void **)&sc3))) return;
    UINT idx = IDXGISwapChain3_GetCurrentBackBufferIndex(sc3);
    ID3D12Resource *res = NULL;
    ID3D11Texture2D *tex = NULL;
    D3D11_RESOURCE_FLAGS fl = { D3D11_BIND_RENDER_TARGET, 0, 0, 0 };
    // o quadro é embrulhado a cada vez e solto em seguida: nada nosso segura a troca de quadros do jogo
    if (SUCCEEDED(IDXGISwapChain3_GetBuffer(sc3, idx, &IID_ID3D12Resource, (void **)&res)) &&
        SUCCEEDED(ID3D11On12Device_CreateWrappedResource(g_d.on12, (IUnknown *)res, &fl, D3D12_RESOURCE_STATE_PRESENT, D3D12_RESOURCE_STATE_PRESENT, &IID_ID3D11Texture2D, (void **)&tex))) {
        ID3D11On12Device_AcquireWrappedResources(g_d.on12, (ID3D11Resource **)&tex, 1);
        desenhaEm(tex);
        ID3D11On12Device_ReleaseWrappedResources(g_d.on12, (ID3D11Resource **)&tex, 1);
        ID3D11DeviceContext_Flush(g_d.ctx);
    }
    SOLTA(tex); SOLTA(res); SOLTA(sc3);
}

// a troca de quadros do D3D12 não entrega a fila de comandos: guarda a última fila "direta" que o jogo usou
typedef void(STDMETHODCALLTYPE *PExecuteCommandLists)(ID3D12CommandQueue *, UINT, ID3D12CommandList *const *);
static PExecuteCommandLists o_ExecuteCommandLists;
static ID3D12CommandQueue *volatile g_filaJogo;

static void STDMETHODCALLTYPE n_ExecuteCommandLists(ID3D12CommandQueue *q, UINT n, ID3D12CommandList *const *l) {
    if (q != g_filaJogo) {
        D3D12_COMMAND_QUEUE_DESC d;
        ID3D12CommandQueue_GetDesc(q, &d);
        if (d.Type == D3D12_COMMAND_LIST_TYPE_DIRECT) {
            ID3D12CommandQueue_AddRef(q);
            ID3D12CommandQueue *velha = (ID3D12CommandQueue *)InterlockedExchangePointer((void *volatile *)&g_filaJogo, q);
            if (velha) ID3D12CommandQueue_Release(velha);
        }
    }
    o_ExecuteCommandLists(q, n, l);
}

// fila do jogo que pertence ao mesmo dispositivo D3D12 da troca de quadros (com referência), ou NULL
static ID3D12CommandQueue *filaDoJogo(ID3D12Device *d12) {
    ID3D12CommandQueue *q = g_filaJogo;
    if (!q) return NULL;
    ID3D12CommandQueue_AddRef(q);
    ID3D12Device *dq = NULL;
    int mesma = SUCCEEDED(ID3D12CommandQueue_GetDevice(q, &IID_ID3D12Device, (void **)&dq)) && dq == d12;
    SOLTA(dq);
    if (!mesma) SOLTA(q);
    return q;
}

static void antesDoQuadro(IDXGISwapChain *sc) {
    contaQuadro();
    confereAtalho();
    if (!g_fpsVisivel || g_falhas >= 3) return;
    __try {
        ID3D11Device *d11 = NULL; ID3D12Device *d12 = NULL;
        if (SUCCEEDED(IDXGISwapChain_GetDevice(sc, &IID_ID3D11Device, (void **)&d11))) { desenha11(sc, d11); SOLTA(d11); }
        else if (SUCCEEDED(IDXGISwapChain_GetDevice(sc, &IID_ID3D12Device, (void **)&d12))) {
            ID3D12CommandQueue *fila = filaDoJogo(d12);
            if (fila) { desenha12(sc, fila); SOLTA(fila); }
            SOLTA(d12);
        } else { static int uma; if (!uma++) logf_("overlay: troca de quadros sem Direct3D 11 nem 12 (só conta os quadros)"); }
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        g_falhas = 99;
        logf_("overlay: erro ao desenhar (0x%08lX); overlay desligado neste jogo", GetExceptionCode());
    }
}

// ---------------------------------------------------------------- funções trocadas
static TabelaVt *tabelaDe(void *sc) {
    void **vt = *(void ***)sc;
    for (LONG i = 0; i < g_nTab; i++) if (g_tab[i].vt == vt) return &g_tab[i];
    return &g_tab[0];
}

static DWORD g_tlsDentro = TLS_OUT_OF_INDEXES; // Present chamado de dentro do Present1 (ou o contrário) conta uma vez só

static HRESULT STDMETHODCALLTYPE n_Present(IDXGISwapChain *sc, UINT sync, UINT fl) {
    TabelaVt *t = tabelaDe(sc);
    int fora = !TlsGetValue(g_tlsDentro);
    if (fora && !(fl & DXGI_PRESENT_TEST)) antesDoQuadro(sc);
    TlsSetValue(g_tlsDentro, (void *)1);
    HRESULT r = t->pres(sc, sync, fl);
    if (fora) TlsSetValue(g_tlsDentro, NULL);
    return r;
}

static HRESULT STDMETHODCALLTYPE n_Present1(IDXGISwapChain1 *sc, UINT sync, UINT fl, const DXGI_PRESENT_PARAMETERS *pp) {
    TabelaVt *t = tabelaDe(sc);
    int fora = !TlsGetValue(g_tlsDentro);
    if (fora && !(fl & DXGI_PRESENT_TEST)) antesDoQuadro((IDXGISwapChain *)sc);
    TlsSetValue(g_tlsDentro, (void *)1);
    HRESULT r = t->pres1(sc, sync, fl, pp);
    if (fora) TlsSetValue(g_tlsDentro, NULL);
    return r;
}

static void trocaNaVt(void **vt, int i, void *novo) {
    DWORD velho;
    if (vt[i] == novo || !VirtualProtect(&vt[i], sizeof(void *), PAGE_READWRITE, &velho)) return;
    InterlockedExchangePointer(&vt[i], novo);
    VirtualProtect(&vt[i], sizeof(void *), velho, &velho);
}

// troca o Present (8) e o Present1 (22) na vtable da troca de quadros
static int instalaNaVt(IDXGISwapChain *sc, const char *qual) {
    void **vt = *(void ***)sc;
    for (LONG i = 0; i < g_nTab; i++) if (g_tab[i].vt == vt) return 1; // mesma vtable de antes
    if (g_nTab >= 4) return 0;
    IDXGISwapChain1 *sc1 = NULL;
    int tem1 = SUCCEEDED(IDXGISwapChain_QueryInterface(sc, &IID_IDXGISwapChain1, (void **)&sc1)) && (void *)sc1 == (void *)sc;
    SOLTA(sc1);
    TabelaVt *t = &g_tab[g_nTab];
    t->vt = vt; t->pres = (PPresent)vt[8]; t->pres1 = tem1 ? (PPresent1)vt[22] : NULL;
    InterlockedIncrement(&g_nTab); // publica os originais antes de trocar
    trocaNaVt(vt, 8, (void *)n_Present);
    if (tem1) trocaNaVt(vt, 22, (void *)n_Present1);
    logf_("overlay: troca de quadros %s preparada", qual);
    return 1;
}

static HWND janelaFalsa(void) {
    WNDCLASSW wc; memset(&wc, 0, sizeof wc);
    wc.lpfnWndProc = DefWindowProcW; wc.hInstance = g_eu; wc.lpszClassName = L"NiwInputOverlay";
    RegisterClassW(&wc);
    return CreateWindowExW(0, L"NiwInputOverlay", L"", WS_OVERLAPPED, 0, 0, 64, 64, NULL, NULL, g_eu, NULL);
}

static int preparaD3D11(void) {
    HMODULE m = LoadLibraryW(L"d3d11.dll");
    PD3D11CreateDeviceAndSwapChain cria = m ? (PD3D11CreateDeviceAndSwapChain)GetProcAddress(m, "D3D11CreateDeviceAndSwapChain") : NULL;
    if (!cria) return 0;
    HWND w = janelaFalsa();
    DXGI_SWAP_CHAIN_DESC sd; memset(&sd, 0, sizeof sd);
    sd.BufferCount = 1; sd.BufferDesc.Width = 64; sd.BufferDesc.Height = 64; sd.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.OutputWindow = w; sd.SampleDesc.Count = 1; sd.Windowed = TRUE; sd.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;
    IDXGISwapChain *sc = NULL; ID3D11Device *dev = NULL; ID3D11DeviceContext *ctx = NULL;
    HRESULT hr = cria(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, NULL, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, NULL, &ctx);
    if (FAILED(hr)) hr = cria(NULL, D3D_DRIVER_TYPE_WARP, NULL, 0, NULL, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, NULL, &ctx);
    int ok = SUCCEEDED(hr) && instalaNaVt(sc, "do Direct3D 10/11");
    if (FAILED(hr)) logf_("overlay: não consegui criar o Direct3D 11 de teste (0x%08lX)", hr);
    SOLTA(sc); SOLTA(ctx); SOLTA(dev);
    DestroyWindow(w);
    return ok;
}

// ExecuteCommandLists é a função 10 da vtable da fila de comandos
static void troca12Fila(ID3D12CommandQueue *fila) {
    void **vt = *(void ***)fila;
    if (vt[10] == (void *)n_ExecuteCommandLists) return;
    o_ExecuteCommandLists = (PExecuteCommandLists)vt[10];
    trocaNaVt(vt, 10, (void *)n_ExecuteCommandLists);
}

static int preparaD3D12(void) {
    HMODULE m12 = GetModuleHandleW(L"d3d12.dll"), mdx = LoadLibraryW(L"dxgi.dll");
    PD3D12CreateDevice cria = m12 ? (PD3D12CreateDevice)GetProcAddress(m12, "D3D12CreateDevice") : NULL;
    PCreateDXGIFactory1 fab = mdx ? (PCreateDXGIFactory1)GetProcAddress(mdx, "CreateDXGIFactory1") : NULL;
    if (!cria || !fab) return 0;
    ID3D12Device *dev = NULL; ID3D12CommandQueue *fila = NULL; IDXGIFactory2 *f = NULL; IDXGISwapChain1 *sc = NULL;
    HWND w = janelaFalsa();
    D3D12_COMMAND_QUEUE_DESC qd; memset(&qd, 0, sizeof qd); qd.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    DXGI_SWAP_CHAIN_DESC1 sd; memset(&sd, 0, sizeof sd);
    sd.Width = 64; sd.Height = 64; sd.Format = DXGI_FORMAT_R8G8B8A8_UNORM; sd.SampleDesc.Count = 1;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.BufferCount = 2; sd.SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD;
    int ok = SUCCEEDED(cria(NULL, D3D_FEATURE_LEVEL_11_0, &IID_ID3D12Device, (void **)&dev)) &&
             SUCCEEDED(ID3D12Device_CreateCommandQueue(dev, &qd, &IID_ID3D12CommandQueue, (void **)&fila)) &&
             (troca12Fila(fila), 1) &&
             SUCCEEDED(fab(&IID_IDXGIFactory2, (void **)&f)) &&
             SUCCEEDED(IDXGIFactory2_CreateSwapChainForHwnd(f, (IUnknown *)fila, w, &sd, NULL, NULL, &sc)) &&
             instalaNaVt((IDXGISwapChain *)sc, "do Direct3D 12");
    if (!ok) logf_("overlay: não consegui preparar o Direct3D 12 de teste");
    SOLTA(sc); SOLTA(f); SOLTA(fila); SOLTA(dev);
    DestroyWindow(w);
    return ok;
}

#include "overlay_9gl.c"

// espera o jogo carregar a parte gráfica e prepara as trocas (fora do DllMain); o OpenGL vai pelas importações
static DWORD WINAPI vigiaGraficos(LPVOID p) {
    (void)p;
    int f11 = 0, f12 = 0, ok11 = 0, ok12 = 0;
    for (int i = 0; i < 1200 && !(ok11 && ok12); i++) { // até 5 minutos
        if (!ok11 && f11 < 3 && GetModuleHandleW(L"dxgi.dll")) { ok11 = preparaD3D11(); if (!ok11) f11++; }
        if (!ok12 && f12 < 3 && GetModuleHandleW(L"d3d12.dll")) { ok12 = preparaD3D12(); if (!ok12) f12++; }
        Sleep(250);
    }
    return 0;
}

static void ligaOverlay(void) {
    opt_overlay = envInt(L"NIWINPUT_OVERLAY", 1);
    opt_fps = envInt(L"NIWINPUT_FPS", 0);
    opt_fpsPos = envInt(L"NIWINPUT_FPS_POS", 0) & 3;
    if (!GetEnvironmentVariableW(L"NIWINPUT_OVERLAY_FOTO", g_foto, MAX_PATH)) g_foto[0] = 0;
    if (!opt_overlay) return;
    g_fpsVisivel = opt_fps;
    g_tlsDentro = TlsAlloc();
    ligaImportacoesGraficas();
    HANDLE t = CreateThread(NULL, 0, vigiaGraficos, NULL, 0, NULL);
    if (t) CloseHandle(t);
}
