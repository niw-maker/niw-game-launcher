// Niw Input — partes do overlay comuns à DLL (DirectX/OpenGL) e à camada Vulkan: contagem de quadros,
// atalhos (Shift+F2 contador, Shift+F1 menu), letras desenhadas pelo GDI numa textura, a caixa do contador
// e o menu dentro do jogo (horas, relógio, FPS, backup do save pedido ao launcher).
// Quem inclui precisa ter logf_() e envInt() antes.

static int opt_overlay = 1, opt_fps, opt_fpsPos;
static volatile LONG g_fpsVisivel, g_menuAberto;
static WCHAR g_foto[MAX_PATH];

// informações do jogo para o menu (NIWINPUT_JOGO, NIWINPUT_ID, NIWINPUT_MINUTOS)
static char g_nomeJogo[128];  // em Windows-1252 (as letras do atlas)
static int g_idJogo, g_minutosAntes;
static ULONGLONG g_inicioSessao;
static char g_msgMenu[160];
static WCHAR g_cano[128] = L"\\\\.\\pipe\\niw-game-launcher"; // NIWINPUT_CANO troca (testes não falam com o launcher de verdade)
static DWORD WINAPI pedeBackup(LPVOID p);
static ULONGLONG g_msgQuando;

// texto em UTF-8 escrito no código (comentários e mensagens) para as letras do atlas
static void cp1252(const char *utf8, char *saida, int tam) {
    WCHAR w[256]; MultiByteToWideChar(CP_UTF8, 0, utf8, -1, w, 256);
    WideCharToMultiByte(1252, 0, w, -1, saida, tam, "?", NULL);
}

static void leInfoJogo(void) {
    WCHAR w[128];
    if (GetEnvironmentVariableW(L"NIWINPUT_JOGO", w, 128)) WideCharToMultiByte(1252, 0, w, -1, g_nomeJogo, sizeof g_nomeJogo, "?", NULL);
    g_idJogo = envInt(L"NIWINPUT_ID", g_idJogo);
    g_minutosAntes = envInt(L"NIWINPUT_MINUTOS", g_minutosAntes);
    if (!g_inicioSessao) g_inicioSessao = GetTickCount64();
    if (envInt(L"NIWINPUT_MENU", 0)) g_menuAberto = 1; // teste: começa com o menu aberto
    GetEnvironmentVariableW(L"NIWINPUT_CANO", g_cano, 128);
    static LONG testeBackup; // teste: pede o backup sozinho, sem apertar o 2
    if (envInt(L"NIWINPUT_TESTE_BACKUP", 0) && g_idJogo && !InterlockedExchange(&testeBackup, 1)) { HANDLE t = CreateThread(NULL, 0, pedeBackup, NULL, 0, NULL); if (t) CloseHandle(t); }
}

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

// ---------------------------------------------------------------- menu: teclado e mouse longe do jogo
static WNDPROC g_wndOriginal;
static HWND g_janelaJogo;

static LRESULT CALLBACK wndMenu(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    if (g_menuAberto && ((m >= WM_KEYFIRST && m <= WM_KEYLAST) || (m >= WM_MOUSEFIRST && m <= WM_MOUSELAST) || m == WM_INPUT))
        return m == WM_INPUT ? DefWindowProcW(w, m, wp, lp) : 0;
    return CallWindowProcW(g_wndOriginal, w, m, wp, lp);
}

static void seguraEntrada(HWND w) {
    if (!w || g_janelaJogo == w) return;
    WNDPROC velho = (WNDPROC)SetWindowLongPtrW(w, GWLP_WNDPROC, (LONG_PTR)wndMenu);
    if (velho) { g_wndOriginal = velho; g_janelaJogo = w; }
}

static void mensagemMenu(const char *utf8) { cp1252(utf8, g_msgMenu, sizeof g_msgMenu); g_msgQuando = GetTickCount64(); }

// backup do save: pedido ao launcher pelo cano \\.\pipe\niw-game-launcher (resposta em texto)
static DWORD WINAPI pedeBackup(LPVOID p) {
    (void)p;
    mensagemMenu("Fazendo backup do save...");
    char pedido[64], resp[160] = "";
    sprintf_s(pedido, sizeof pedido, "backup %d\n", g_idJogo);
    HANDLE h = INVALID_HANDLE_VALUE;
    if (WaitNamedPipeW(g_cano, 3000))
        h = CreateFileW(g_cano, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, 0, NULL);
    if (h == INVALID_HANDLE_VALUE) { mensagemMenu("O launcher precisa estar aberto para o backup"); return 0; }
    DWORD n = 0;
    WriteFile(h, pedido, (DWORD)strlen(pedido), &n, NULL);
    if (ReadFile(h, resp, sizeof resp - 1, &n, NULL) && n) {
        resp[n] = 0;
        char *fim = strpbrk(resp, "\r\n"); if (fim) *fim = 0;
        mensagemMenu(resp); // o launcher responde em UTF-8
    } else mensagemMenu("O launcher não respondeu");
    CloseHandle(h);
    logf_("overlay: backup pedido pelo menu: %s", g_msgMenu);
    return 0;
}

static int teclaNova(int vk, int *antes) {
    int agora = (GetAsyncKeyState(vk) & 0x8000) != 0;
    int nova = agora && !*antes;
    *antes = agora;
    return nova;
}

// atalhos, só com o jogo em primeiro plano: Shift+F2 contador, Shift+F1 menu; no menu: 1 FPS, 2 backup, Esc fecha
static void confereAtalho(void) {
    static int aF2, aF1, a1, a2, aEsc;
    int shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
    int f2 = teclaNova(VK_F2, &aF2), f1 = teclaNova(VK_F1, &aF1), um = teclaNova('1', &a1), dois = teclaNova('2', &a2), esc = teclaNova(VK_ESCAPE, &aEsc);
    if (!(f2 || f1 || um || dois || esc)) return;
    HWND frente = GetForegroundWindow();
    DWORD pid = 0; GetWindowThreadProcessId(frente, &pid);
    if (pid != GetCurrentProcessId()) return;
    int trocaFps = (shift && f2) || (g_menuAberto && (um || f2));
    if (trocaFps) {
        LONG v = !g_fpsVisivel; InterlockedExchange(&g_fpsVisivel, v);
        logf_("overlay: contador de FPS %s", v ? "ligado" : "desligado");
    }
    if (shift && f1) {
        LONG v = !g_menuAberto;
        if (v) { leInfoJogo(); seguraEntrada(frente); }
        InterlockedExchange(&g_menuAberto, v);
        logf_("overlay: menu %s (Shift+F1)", v ? "aberto" : "fechado");
    } else if (g_menuAberto && esc) {
        InterlockedExchange(&g_menuAberto, 0);
    } else if (g_menuAberto && dois) {
        if (!g_idJogo) mensagemMenu("Backup só para jogos da biblioteca do launcher");
        else { HANDLE t = CreateThread(NULL, 0, pedeBackup, NULL, 0, NULL); if (t) CloseHandle(t); }
    }
}

// ---------------------------------------------------------------- letras (desenhadas pelo GDI numa textura)
// ASCII e as letras acentuadas do Windows-1252, em linhas
#define ATLAS_W 1024
#define ATLAS_H 512
typedef struct { float u0, u1, v0, v1, larg; } Glifo;
static Glifo g_gl[256];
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
    int x = 2, y = 2, alt = tm.tmHeight + 4;
    for (int c = 32; c < 256; c++) {
        if (c >= 127 && c < 160) continue;
        char b = (char)c; WCHAR w;
        MultiByteToWideChar(1252, 0, &b, 1, &w, 1);
        SIZE s; GetTextExtentPoint32W(dc, &w, 1, &s);
        if (x + s.cx + 4 > ATLAS_W) { x = 2; y += alt; }
        if (y + alt > ATLAS_H) break;
        TextOutW(dc, x, y, &w, 1);
        Glifo *g = &g_gl[c];
        g->u0 = (float)x / ATLAS_W; g->u1 = (float)(x + s.cx) / ATLAS_W;
        g->v0 = (float)y / ATLAS_H; g->v1 = (float)(y + tm.tmHeight) / ATLAS_H; g->larg = (float)s.cx;
        x += s.cx + 4;
    }
    // quadradinho branco: fundo das caixas
    if (x + 12 > ATLAS_W) { x = 2; y += alt; }
    RECT r = { x, y, x + 8, y + 8 }; FillRect(dc, &r, (HBRUSH)GetStockObject(WHITE_BRUSH));
    g_uBranco = (x + 4.0f) / ATLAS_W; g_vBranco = (y + 4.0f) / ATLAS_H;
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

// o atlas é feito uma vez e reaproveitado (Direct3D 9/11/12, OpenGL e Vulkan)
static BYTE *g_atlas;
static BYTE *pegaAtlas(void) { if (!g_atlas) g_atlas = criaAtlas(); return g_atlas; }

typedef struct { float x, y, u, v, r, g, b, a; } Vertice;
#define MAX_VERT (6 * 700)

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

static void caixa(float x0, float y0, float x1, float y1, const float *c, float W, float H) { quad(x0, y0, x1, y1, g_uBranco, g_vBranco, g_uBranco, g_vBranco, c, W, H); }

static float largTexto(const char *s, float esc) { float w = 0; for (; *s; s++) w += g_gl[(unsigned char)*s].larg * esc; return w; }

static float texto(const char *s, float x, float y, float esc, const float *c, float W, float H) {
    for (; *s; s++) {
        Glifo *g = &g_gl[(unsigned char)*s];
        if (g->larg <= 0) continue;
        quad(x, y, x + g->larg * esc, y + g_altLetra * esc, g->u0, g->v0, g->u1, g->v1, c, W, H);
        x += g->larg * esc;
    }
    return x;
}

static const float COR_VERDE[4] = { 0.64f, 0.90f, 0.21f, 1 }, COR_BRANCO[4] = { 1, 1, 1, 1 }, COR_CINZA[4] = { 0.75f, 0.75f, 0.78f, 1 },
    COR_FUNDO[4] = { 0, 0, 0, 0.6f }, COR_ROSA[4] = { 0.96f, 0.45f, 0.71f, 1 }, COR_PAINEL[4] = { 0.06f, 0.05f, 0.09f, 0.88f };

static void montaContador(float W, float H) {
    float esc = H / 1620.0f; if (esc < 0.4f) esc = 0.4f;
    char num[16], ms[24];
    if (g_fps > 0) sprintf_s(num, sizeof num, "%d", (int)(g_fps + 0.5f)); else strcpy_s(num, sizeof num, "--");
    if (g_ms > 0) sprintf_s(ms, sizeof ms, "  %.1f ms", g_ms); else ms[0] = 0;
    float pad = 10 * esc, larg = largTexto(num, esc) + largTexto(" FPS", esc) + largTexto(ms, esc * 0.8f), alt = g_altLetra * esc;
    float margem = 12 * esc;
    float x = (opt_fpsPos & 1) ? W - margem - larg - 2 * pad : margem;
    float y = (opt_fpsPos & 2) ? H - margem - alt - 2 * pad : margem;
    caixa(x, y, x + larg + 2 * pad, y + alt + 2 * pad, COR_FUNDO, W, H);
    float cx = texto(num, x + pad, y + pad, esc, COR_VERDE, W, H);
    cx = texto(" FPS", cx, y + pad, esc, COR_BRANCO, W, H);
    texto(ms, cx, y + pad + alt * 0.12f, esc * 0.8f, COR_CINZA, W, H);
}

static void horasTxt(int min, char *s, int tam) {
    if (min < 60) sprintf_s(s, tam, "%d min", min);
    else sprintf_s(s, tam, "%dh %02dmin", min / 60, min % 60);
}

// painel do menu (Shift+F1), no meio da tela
static void montaMenu(float W, float H) {
    float esc = H / 1300.0f; if (esc < 0.45f) esc = 0.45f;
    float lh = g_altLetra * esc * 1.25f, pad = 28 * esc, larg = 760 * esc;
    char l[8][200], t[200], h1[48], h2[48];
    int sessao = g_inicioSessao ? (int)((GetTickCount64() - g_inicioSessao) / 60000) : 0;
    horasTxt(sessao, h1, sizeof h1); horasTxt(g_minutosAntes + sessao, h2, sizeof h2);
    SYSTEMTIME st; GetLocalTime(&st);
    sprintf_s(t, sizeof t, "Sessão: %s     Total: %s", h1, h2); cp1252(t, l[0], 200);
    sprintf_s(t, sizeof t, "Horário: %02d:%02d", st.wHour, st.wMinute); cp1252(t, l[1], 200);
    sprintf_s(t, sizeof t, "[1]  Contador de FPS: %s", g_fpsVisivel ? "ligado" : "desligado"); cp1252(t, l[2], 200);
    cp1252("[2]  Fazer backup do save agora", l[3], 200);
    cp1252("[Esc]  Fechar          (Shift+F1 abre e fecha)", l[4], 200);
    const char *nome = g_nomeJogo[0] ? g_nomeJogo : "Jogo";
    float precisa = largTexto(nome, esc * 1.1f) + 2 * pad;
    if (precisa > larg) larg = precisa < W * 0.9f ? precisa : W * 0.9f; // nome comprido: painel mais largo
    int temMsg = g_msgMenu[0] && GetTickCount64() - g_msgQuando < 8000;
    float altPainel = pad * 2 + lh * (temMsg ? 8.4f : 7.2f);
    float x = (W - larg) / 2, y = (H - altPainel) / 2;
    caixa(x, y, x + larg, y + altPainel, COR_PAINEL, W, H);
    caixa(x, y, x + larg, y + 4 * esc, COR_ROSA, W, H);
    float cy = y + pad;
    texto("Niw Game Launcher", x + pad, cy, esc * 0.7f, COR_ROSA, W, H); cy += lh * 0.8f;
    texto(nome, x + pad, cy, esc * 1.1f, COR_BRANCO, W, H); cy += lh * 1.4f;
    texto(l[0], x + pad, cy, esc * 0.8f, COR_CINZA, W, H); cy += lh;
    texto(l[1], x + pad, cy, esc * 0.8f, COR_CINZA, W, H); cy += lh * 1.2f;
    texto(l[2], x + pad, cy, esc * 0.85f, COR_BRANCO, W, H); cy += lh;
    texto(l[3], x + pad, cy, esc * 0.85f, COR_BRANCO, W, H); cy += lh;
    texto(l[4], x + pad, cy, esc * 0.7f, COR_CINZA, W, H); cy += lh;
    if (temMsg) texto(g_msgMenu, x + pad, cy + lh * 0.2f, esc * 0.8f, COR_VERDE, W, H);
}

// monta em g_v (coordenadas -1..1) tudo o que o overlay mostra para uma tela W x H (igual em todas as APIs)
static void montaOverlay(float W, float H) {
    g_nv = 0;
    if (g_fpsVisivel) montaContador(W, H);
    if (g_menuAberto) montaMenu(W, H);
}

// algo para desenhar neste quadro?
static int overlayVisivel(void) { return g_fpsVisivel || g_menuAberto; }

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
