// Niw Input — partes do overlay comuns à DLL (DirectX/OpenGL) e à camada Vulkan: contagem de quadros,
// atalho Shift+F2, letras desenhadas pelo GDI numa textura e a caixa do contador.
// Quem inclui precisa ter logf_() e envInt() antes.

static int opt_overlay = 1, opt_fps, opt_fpsPos;
static int g_tarde; // a DLL entrou com o jogo já aberto (jogos da Steam): procura o que o jogo já criou
static volatile LONG g_fpsVisivel;
static WCHAR g_foto[MAX_PATH];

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

typedef struct { float x, y, u, v, r, g, b, a; } Vertice;
#define MAX_VERT (6 * 64)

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

