// Niw Input — partes do overlay comuns à DLL (DirectX/OpenGL) e à camada Vulkan: contagem de quadros,
// atalhos (Shift+F2 contador, Shift+F1 menu), letras desenhadas pelo GDI numa textura, a caixa do contador
// e o menu dentro do jogo, como o da Steam: cursor próprio, botões com o mouse, teclado e controle, e o jogo
// sem receber nada enquanto o menu está aberto.
// Quem inclui precisa ter logf_() e envInt() antes. A DLL (niwinput.dll) define NIW_DLL: nela ficam também
// os ganchos que seguram a entrada do jogo (entrada.c) e o estado que a camada Vulkan usa junto.

// ---------------------------------------------------------------- estado do overlay
// Na camada Vulkan, se a DLL estiver no mesmo jogo, o estado usado é o DELA (um menu só para os dois)
typedef struct {
    volatile LONG fpsVisivel, menuAberto;
    int fpsPos;
    char nomeJogo[128]; int idJogo, minutosAntes; ULONGLONG inicioSessao; // nome em Windows-1252 (as letras do atlas)
    char msgMenu[160]; ULONGLONG msgQuando;
    float W, H;                      // tela do último quadro desenhado
    float mx, my; int mouseVisivel;  // cursor em pixels da tela do jogo
    int foco, aperto;                // botão em destaque; botão apertado com o mouse (-1 = nenhum)
    int nBot; float bot[8][4]; int acaoBot[8];
    // o que é devolvido ao jogo quando o menu fecha
    HWND janela; POINT posAntes; RECT clipJogo; int temClip; HCURSOR cursorJogo; int cursorTrocado;
} EstadoOv;
static EstadoOv g_ovLocal;
static EstadoOv *g_ov = &g_ovLocal;
#define g_fpsVisivel (g_ov->fpsVisivel)
#define g_menuAberto (g_ov->menuAberto)
#define opt_fpsPos (g_ov->fpsPos)
#define g_nomeJogo (g_ov->nomeJogo)
#define g_idJogo (g_ov->idJogo)
#define g_minutosAntes (g_ov->minutosAntes)
#define g_inicioSessao (g_ov->inicioSessao)
#define g_msgMenu (g_ov->msgMenu)
#define g_msgQuando (g_ov->msgQuando)

static int opt_overlay = 1, opt_fps;
static WCHAR g_foto[MAX_PATH];
static WCHAR g_cano[128] = L"\\\\.\\pipe\\niw-game-launcher"; // NIWINPUT_CANO troca (testes não falam com o launcher de verdade)
static volatile LONG g_rawVisto; // a DLL vê o jogo ler a entrada crua (GetRawInputData): o WM_INPUT pode seguir até o jogo
static int g_abrirNoInicio, g_testeClique = -1, g_mouseFixo; // testes: NIWINPUT_MENU=1 (menu aberto) e NIWINPUT_TESTE_CLIQUE=<botão>
static DWORD WINAPI pedeBackup(LPVOID p);
static void abreMenu(HWND w);

enum { A_FPS, A_POS, A_BACKUP, A_FECHAR };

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
    GetEnvironmentVariableW(L"NIWINPUT_CANO", g_cano, 128);
    static LONG uma;
    if (!InterlockedExchange(&uma, 1)) {
        g_abrirNoInicio = envInt(L"NIWINPUT_MENU", 0);
        g_testeClique = envInt(L"NIWINPUT_TESTE_CLIQUE", -1);
        if (envInt(L"NIWINPUT_TESTE_BACKUP", 0) && g_idJogo) { HANDLE t = CreateThread(NULL, 0, pedeBackup, NULL, 0, NULL); if (t) CloseHandle(t); }
    }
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

// ---------------------------------------------------------------- menu: a janela do jogo não recebe a entrada
static WNDPROC g_wndOriginal;
static HWND g_janelaJogo;

// o que o jogo não recebe com o menu aberto: teclas e botões APERTADOS, movimento e roda do mouse.
// Soltar tecla/botão passa (senão o jogo acha que a tecla ficou presa ao fechar o menu).
static int entradaBloqueada(UINT m) {
    switch (m) {
    case WM_KEYDOWN: case WM_SYSKEYDOWN: case WM_CHAR: case WM_SYSCHAR: case WM_DEADCHAR: case WM_SYSDEADCHAR: case WM_UNICHAR:
    case WM_MOUSEMOVE: case WM_LBUTTONDOWN: case WM_LBUTTONDBLCLK: case WM_RBUTTONDOWN: case WM_RBUTTONDBLCLK:
    case WM_MBUTTONDOWN: case WM_MBUTTONDBLCLK: case WM_XBUTTONDOWN: case WM_XBUTTONDBLCLK: case WM_MOUSEWHEEL: case WM_MOUSEHWHEEL:
        return 1;
    }
    return 0;
}

static LRESULT CALLBACK wndMenu(HWND w, UINT m, WPARAM wp, LPARAM lp) {
    if (g_menuAberto) {
        if (m == WM_SYSKEYDOWN && wp == VK_F4) return DefWindowProcW(w, m, wp, lp); // Alt+F4 continua fechando o jogo
        if (entradaBloqueada(m)) return 0;
        if (m == WM_INPUT && !g_rawVisto) return DefWindowProcW(w, m, wp, lp);
        if (m == WM_SETCURSOR && LOWORD(lp) == HTCLIENT) { SetCursor(NULL); return TRUE; } // o menu desenha o próprio cursor
    }
    return CallWindowProcW(g_wndOriginal, w, m, wp, lp);
}

static void seguraEntrada(HWND w) {
    if (!w || g_janelaJogo == w) return;
    WNDPROC velho = (WNDPROC)SetWindowLongPtrW(w, GWLP_WNDPROC, (LONG_PTR)wndMenu);
    if (velho) { g_wndOriginal = velho; g_janelaJogo = w; }
}

static void mensagemMenu(const char *utf8) { cp1252(utf8, g_msgMenu, sizeof g_msgMenu); g_msgQuando = GetTickCount64(); }

// conversa com o launcher pelo cano \\.\pipe\niw-game-launcher: manda uma linha, recebe uma linha (UTF-8)
static int falaLauncher(const char *pedido, char *resp, int tam) {
    HANDLE h = INVALID_HANDLE_VALUE;
    if (WaitNamedPipeW(g_cano, 3000))
        h = CreateFileW(g_cano, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, 0, NULL);
    if (h == INVALID_HANDLE_VALUE) return -1;
    DWORD n = 0; int ok = 0;
    WriteFile(h, pedido, (DWORD)strlen(pedido), &n, NULL);
    resp[0] = 0;
    if (ReadFile(h, resp, tam - 1, &n, NULL) && n) {
        resp[n] = 0; ok = 1;
        char *fim = strpbrk(resp, "\r\n"); if (fim) *fim = 0;
    }
    CloseHandle(h);
    return ok;
}

// backup do save pedido ao launcher (a resposta aparece no menu)
static DWORD WINAPI pedeBackup(LPVOID p) {
    (void)p;
    mensagemMenu("Fazendo backup do save...");
    char pedido[64], resp[160];
    sprintf_s(pedido, sizeof pedido, "backup %d\n", g_idJogo);
    int r = falaLauncher(pedido, resp, sizeof resp);
    if (r < 0) { mensagemMenu("O launcher precisa estar aberto para o backup"); return 0; }
    mensagemMenu(r ? resp : "O launcher não respondeu");
    logf_("overlay: backup pedido pelo menu: %s", g_msgMenu);
    return 0;
}

// posição do contador escolhida no menu: o launcher guarda para os próximos jogos
static DWORD WINAPI guardaPosicao(LPVOID p) {
    char pedido[32], resp[64];
    sprintf_s(pedido, sizeof pedido, "pos %d\n", (int)(INT_PTR)p);
    falaLauncher(pedido, resp, sizeof resp);
    return 0;
}

static int teclaNova(int vk, int *antes) {
    int agora = (GetAsyncKeyState(vk) & 0x8000) != 0;
    int nova = agora && !*antes;
    *antes = agora;
    return nova;
}

static int jogoNaFrente(void) {
    DWORD pid = 0; GetWindowThreadProcessId(GetForegroundWindow(), &pid);
    return pid == GetCurrentProcessId();
}

// janela principal do jogo (a maior janela visível do processo), quando não é a que está na frente
static BOOL CALLBACK achaJanela(HWND w, LPARAM lp) {
    DWORD pid = 0; GetWindowThreadProcessId(w, &pid);
    RECT r;
    if (pid == GetCurrentProcessId() && IsWindowVisible(w) && !GetWindow(w, GW_OWNER) && GetWindowRect(w, &r)) {
        HWND *melhor = (HWND *)lp; RECT m;
        if (!*melhor || (GetWindowRect(*melhor, &m) && (r.right - r.left) * (r.bottom - r.top) > (m.right - m.left) * (m.bottom - m.top))) *melhor = w;
    }
    return TRUE;
}
static HWND janelaDoJogo(void) {
    if (jogoNaFrente()) return GetForegroundWindow();
    HWND w = NULL; EnumWindows(achaJanela, (LPARAM)&w);
    return w;
}

// o cursor está preso numa área (jogos em primeira pessoa prendem no meio da janela)?
static int clipDeVerdade(const RECT *c) {
    int x = GetSystemMetrics(SM_XVIRTUALSCREEN), y = GetSystemMetrics(SM_YVIRTUALSCREEN);
    return !(c->left <= x && c->top <= y && c->right >= x + GetSystemMetrics(SM_CXVIRTUALSCREEN) && c->bottom >= y + GetSystemMetrics(SM_CYVIRTUALSCREEN));
}

#ifdef NIW_DLL
static void menuMudou(int aberto); // entrada.c: DirectInput e companhia
#else
static void menuMudou(int aberto) { (void)aberto; }
#endif

static void abreMenu(HWND w) {
    if (!w) w = janelaDoJogo();
    leInfoJogo();
    seguraEntrada(w);
    g_ov->janela = w; g_ov->foco = -1; g_ov->aperto = -1;
    GetCursorPos(&g_ov->posAntes);
    g_ov->temClip = 0;
    if (jogoNaFrente()) {
        // solta o cursor (o jogo pode tê-lo preso) e dispara um WM_SETCURSOR para esconder o cursor do jogo
        RECT c; if (GetClipCursor(&c) && clipDeVerdade(&c)) { g_ov->clipJogo = c; g_ov->temClip = 1; }
        ClipCursor(NULL);
        SetCursorPos(g_ov->posAntes.x, g_ov->posAntes.y);
    }
    g_ov->cursorJogo = SetCursor(NULL); g_ov->cursorTrocado = 1;
    InterlockedExchange(&g_menuAberto, 1);
    menuMudou(1);
    logf_("overlay: menu aberto");
}

static void fechaMenu(void) {
    InterlockedExchange(&g_menuAberto, 0);
    // devolve o cursor como o jogo deixou (posição e área presa); só com o jogo na frente
    if (jogoNaFrente()) {
        if (g_ov->temClip) ClipCursor(&g_ov->clipJogo);
        SetCursorPos(g_ov->posAntes.x, g_ov->posAntes.y);
    }
    if (g_ov->cursorTrocado) { SetCursor(g_ov->cursorJogo); g_ov->cursorTrocado = 0; }
    menuMudou(0);
    logf_("overlay: menu fechado");
}

static void trocaFps(void) {
    LONG v = !g_fpsVisivel; InterlockedExchange(&g_fpsVisivel, v);
    logf_("overlay: contador de FPS %s", v ? "ligado" : "desligado");
}

static void acaoMenu(int a) {
    if (a == A_FPS) trocaFps();
    else if (a == A_POS) {
        static const int prox[4] = { 1, 3, 0, 2 }; // sentido horário: sup. esq. → sup. dir. → inf. dir. → inf. esq.
        opt_fpsPos = prox[opt_fpsPos & 3];
        if (!g_fpsVisivel) InterlockedExchange(&g_fpsVisivel, 1);
        HANDLE t = CreateThread(NULL, 0, guardaPosicao, (LPVOID)(INT_PTR)opt_fpsPos, 0, NULL); if (t) CloseHandle(t);
        logf_("overlay: contador de FPS no canto %d", opt_fpsPos);
    } else if (a == A_BACKUP) {
        if (!g_idJogo) mensagemMenu("Backup só para jogos da biblioteca do launcher");
        else { HANDLE t = CreateThread(NULL, 0, pedeBackup, NULL, 0, NULL); if (t) CloseHandle(t); }
    } else if (a == A_FECHAR) fechaMenu();
}

// cursor em pixels da tela do jogo (a tela pode ter outro tamanho que a área da janela)
static void atualizaMouse(void) {
    if (g_mouseFixo) return;
    POINT p; RECT c; HWND w = g_ov->janela;
    if (!w || !GetCursorPos(&p) || !ScreenToClient(w, &p) || !GetClientRect(w, &c) || c.right <= 0 || c.bottom <= 0 || g_ov->W <= 0) { g_ov->mouseVisivel = 0; return; }
    g_ov->mx = p.x * g_ov->W / c.right; g_ov->my = p.y * g_ov->H / c.bottom;
    g_ov->mouseVisivel = p.x >= 0 && p.y >= 0 && p.x < c.right && p.y < c.bottom;
}

static int botaoEm(float x, float y) {
    for (int i = 0; i < g_ov->nBot; i++) { float *b = g_ov->bot[i]; if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]) return i; }
    return -1;
}

// controle (XInput): no menu, direcional/analógico escolhe, A confirma, B fecha
typedef struct { DWORD pacote; WORD botoes; BYTE lt, rt; SHORT lx, ly, rx, ry; } PadMenu;
typedef DWORD(WINAPI *PLePad)(DWORD, PadMenu *);
static PLePad g_lePad; // a DLL com o controle ligado usa a própria XInput (vê os controles PlayStation também)
static WORD lePads(void) {
    static int carregou; static ULONGLONG quando; static int ligados = 0xF;
    if (!g_lePad && !carregou) {
        carregou = 1;
        WCHAR p[MAX_PATH]; GetSystemDirectoryW(p, MAX_PATH); lstrcatW(p, L"\\xinput1_4.dll");
        HMODULE x = LoadLibraryW(p);
        if (x) g_lePad = (PLePad)GetProcAddress(x, "XInputGetState");
    }
    if (!g_lePad) return 0;
    ULONGLONG agora = GetTickCount64();
    int todos = agora - quando > 1000; // posição vazia é lenta para consultar: só de vez em quando
    if (todos) quando = agora;
    WORD b = 0;
    for (DWORD i = 0; i < 4; i++) {
        if (!todos && !(ligados & (1 << i))) continue;
        PadMenu s;
        if (g_lePad(i, &s) == ERROR_SUCCESS) {
            ligados |= 1 << i;
            b |= s.botoes;
            if (s.ly > 16000) b |= 0x0001;
            if (s.ly < -16000) b |= 0x0002;
        } else ligados &= ~(1 << i);
    }
    return b;
}

// a cada quadro: atalhos, mouse, teclado e controle do menu (veja confereAtalho)
static void confereAtalhoDentro(void) {
    static int aF2, aF1, a1, a2, aEsc, aCima, aBaixo, aTab, aEnter, aEspaco, aMouse;
    static WORD padAntes; static float mxAntes = -1, myAntes = -1;
    int shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
    int f2 = teclaNova(VK_F2, &aF2), f1 = teclaNova(VK_F1, &aF1), um = teclaNova('1', &a1), dois = teclaNova('2', &a2), esc = teclaNova(VK_ESCAPE, &aEsc);
    int cima = teclaNova(VK_UP, &aCima), baixo = teclaNova(VK_DOWN, &aBaixo), tab = teclaNova(VK_TAB, &aTab);
    int enter = teclaNova(VK_RETURN, &aEnter) | teclaNova(VK_SPACE, &aEspaco);
    if (g_abrirNoInicio && !g_menuAberto) { g_abrirNoInicio = 0; abreMenu(NULL); }
    int aberto = g_menuAberto;
    if (!aberto && !(f2 || f1)) return;
    int frente = jogoNaFrente();
    if (frente && shift && f1) { if (aberto) fechaMenu(); else abreMenu(GetForegroundWindow()); return; }
    if (frente && shift && f2) { trocaFps(); return; }
    if (!aberto) return;

    // mouse
    if (frente) { RECT c; if (GetClipCursor(&c) && clipDeVerdade(&c)) { g_ov->clipJogo = c; g_ov->temClip = 1; ClipCursor(NULL); } } // o jogo prendeu de novo (sem os ganchos da DLL)
    atualizaMouse();
    int sob = g_ov->mouseVisivel ? botaoEm(g_ov->mx, g_ov->my) : -1;
    if (g_ov->mx != mxAntes || g_ov->my != myAntes) { if (mxAntes >= 0) g_ov->foco = sob; mxAntes = g_ov->mx; myAntes = g_ov->my; }
    int botao = frente && (GetAsyncKeyState(GetSystemMetrics(SM_SWAPBUTTON) ? VK_RBUTTON : VK_LBUTTON) & 0x8000);
    if (g_testeClique >= 0 && g_quadrosTotal > 40 && g_testeClique < g_ov->nBot) {
        // teste: põe o cursor no meio do botão e clica (sem mexer no mouse de verdade)
        float *b = g_ov->bot[g_testeClique];
        g_ov->mx = (b[0] + b[2]) / 2; g_ov->my = (b[1] + b[3]) / 2; g_ov->mouseVisivel = 1; g_mouseFixo = 1;
        sob = botaoEm(g_ov->mx, g_ov->my); g_ov->foco = sob;
        logf_("overlay: clique de teste no botão %d", sob);
        if (sob >= 0) acaoMenu(g_ov->acaoBot[sob]);
        g_testeClique = -1;
        return;
    }
    if (botao && !aMouse) g_ov->aperto = sob;
    if (!botao && aMouse) { if (g_ov->aperto >= 0 && g_ov->aperto == sob) { aMouse = 0; acaoMenu(g_ov->acaoBot[sob]); return; } g_ov->aperto = -1; }
    aMouse = botao;
    if (!frente) return;

    // teclado e controle
    WORD pad = lePads(), padNovo = pad & ~padAntes; padAntes = pad;
    int n = g_ov->nBot;
    if (padNovo & 0x0001) cima = 1;
    if (padNovo & 0x0002) baixo = 1;
    if (padNovo & 0x1000) enter = 1;
    if ((padNovo & 0x2000) || esc) { fechaMenu(); return; }
    if (n > 0 && cima) g_ov->foco = g_ov->foco <= 0 ? n - 1 : g_ov->foco - 1;
    if (n > 0 && (baixo || tab)) g_ov->foco = g_ov->foco < 0 || g_ov->foco >= n - 1 ? 0 : g_ov->foco + 1;
    if (enter && g_ov->foco >= 0 && g_ov->foco < n) { acaoMenu(g_ov->acaoBot[g_ov->foco]); return; }
    if (um) trocaFps();
    if (dois) acaoMenu(A_BACKUP);
}

// a DLL e a camada Vulkan podem conferir no mesmo instante (NVIDIA apresenta o Vulkan pela DXGI): uma de cada vez,
// senão um clique valeria duas vezes
static void confereAtalho(void) {
    static volatile LONG ocupado;
    if (InterlockedExchange(&ocupado, 1)) return;
    confereAtalhoDentro();
    InterlockedExchange(&ocupado, 0);
}

// ---------------------------------------------------------------- letras (desenhadas pelo GDI numa textura)
// ASCII e as letras acentuadas do Windows-1252, em linhas; nos códigos 1 e 2, o cursor (contorno e miolo)
#define ATLAS_W 1024
#define ATLAS_H 512
typedef struct { float u0, u1, v0, v1, larg; } Glifo;
static Glifo g_gl[256];
static float g_altLetra, g_uBranco, g_vBranco;
#define CURSOR_W 34
#define CURSOR_H 46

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
    x = 2; y += alt;
    RECT r = { x, y, x + 8, y + 8 }; FillRect(dc, &r, (HBRUSH)GetStockObject(WHITE_BRUSH));
    g_uBranco = (x + 4.0f) / ATLAS_W; g_vBranco = (y + 4.0f) / ATLAS_H;
    // cursor em seta, com a ponta em (3,3) de cada célula: contorno (seta engordada) e miolo
    HPEN caneta = CreatePen(PS_SOLID, 5, RGB(255, 255, 255));
    HGDIOBJ velhaCaneta = SelectObject(dc, caneta), velhoPincel = SelectObject(dc, GetStockObject(WHITE_BRUSH));
    for (int k = 0; k < 2; k++) {
        int cx = 20 + k * (CURSOR_W + 8), cy = y;
        static const POINT seta[7] = { { 0, 0 }, { 0, 34 }, { 8, 26 }, { 14, 39 }, { 19, 37 }, { 13, 25 }, { 24, 25 } };
        POINT p[7]; for (int i = 0; i < 7; i++) { p[i].x = cx + 3 + seta[i].x; p[i].y = cy + 3 + seta[i].y; }
        SelectObject(dc, k == 0 ? (HGDIOBJ)caneta : GetStockObject(NULL_PEN));
        Polygon(dc, p, 7);
        Glifo *g = &g_gl[1 + k];
        g->u0 = (float)cx / ATLAS_W; g->u1 = (float)(cx + CURSOR_W) / ATLAS_W;
        g->v0 = (float)cy / ATLAS_H; g->v1 = (float)(cy + CURSOR_H) / ATLAS_H; g->larg = 0; // larg 0: não entra no texto
    }
    SelectObject(dc, velhaCaneta); SelectObject(dc, velhoPincel); DeleteObject(caneta);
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
#define MAX_VERT (6 * 1200)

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
    COR_FUNDO[4] = { 0, 0, 0, 0.6f }, COR_ROSA[4] = { 0.96f, 0.45f, 0.71f, 1 }, COR_PAINEL[4] = { 0.06f, 0.05f, 0.09f, 0.92f },
    COR_ESCURECE[4] = { 0, 0, 0, 0.45f }, COR_BOTAO[4] = { 1, 1, 1, 0.06f }, COR_BOTAO_FOCO[4] = { 0.96f, 0.45f, 0.71f, 0.28f },
    COR_PRETO[4] = { 0, 0, 0, 0.9f };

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

// um botão do menu: rótulo à esquerda, valor à direita; guardado para o mouse achar
static void botaoMenu(int acao, const char *rotulo, const char *valor, float x, float y, float larg, float alt, float esc, float W, float H) {
    int i = g_ov->nBot;
    if (i >= 8) return;
    float *b = g_ov->bot[i];
    b[0] = x; b[1] = y; b[2] = x + larg; b[3] = y + alt;
    g_ov->acaoBot[i] = acao; g_ov->nBot = i + 1;
    int foco = g_ov->foco == i;
    caixa(x, y, x + larg, y + alt, foco ? COR_BOTAO_FOCO : COR_BOTAO, W, H);
    if (foco) caixa(x, y, x + 5 * esc, y + alt, COR_ROSA, W, H);
    float ty = y + (alt - g_altLetra * esc * 0.85f) / 2, pad = 22 * esc;
    char t[200];
    cp1252(rotulo, t, sizeof t); texto(t, x + pad, ty, esc * 0.85f, COR_BRANCO, W, H);
    if (valor) { cp1252(valor, t, sizeof t); texto(t, x + larg - pad - largTexto(t, esc * 0.85f), ty, esc * 0.85f, COR_VERDE, W, H); }
}

// painel do menu (Shift+F1), no meio da tela, com o jogo escurecido atrás
static void montaMenu(float W, float H) {
    float esc = H / 1300.0f; if (esc < 0.45f) esc = 0.45f;
    float lh = g_altLetra * esc * 1.25f, pad = 30 * esc, larg = 820 * esc;
    char l0[200], t[200], h1[48], h2[48];
    int sessao = g_inicioSessao ? (int)((GetTickCount64() - g_inicioSessao) / 60000) : 0;
    horasTxt(sessao, h1, sizeof h1); horasTxt(g_minutosAntes + sessao, h2, sizeof h2);
    SYSTEMTIME st; GetLocalTime(&st);
    sprintf_s(t, sizeof t, "Sessão: %s     Total: %s     %02d:%02d", h1, h2, st.wHour, st.wMinute); cp1252(t, l0, 200);
    const char *nome = g_nomeJogo[0] ? g_nomeJogo : "Jogo";
    float precisa = largTexto(nome, esc * 1.1f) + 2 * pad;
    if (precisa > larg) larg = precisa < W * 0.9f ? precisa : W * 0.9f; // nome comprido: painel mais largo
    int temMsg = g_msgMenu[0] && GetTickCount64() - g_msgQuando < 8000;
    float altBot = lh * 1.55f, vao = 8 * esc;
    float altPainel = pad * 2 + lh * 3.6f + 4 * (altBot + vao) + lh * (temMsg ? 2.1f : 1.0f);
    float x = (W - larg) / 2, y = (H - altPainel) / 2;
    caixa(0, 0, W, H, COR_ESCURECE, W, H);
    caixa(x, y, x + larg, y + altPainel, COR_PAINEL, W, H);
    caixa(x, y, x + larg, y + 4 * esc, COR_ROSA, W, H);
    float cy = y + pad;
    texto("Niw Game Launcher", x + pad, cy, esc * 0.7f, COR_ROSA, W, H); cy += lh * 0.8f;
    texto(nome, x + pad, cy, esc * 1.1f, COR_BRANCO, W, H); cy += lh * 1.45f;
    texto(l0, x + pad, cy, esc * 0.8f, COR_CINZA, W, H); cy += lh * 1.35f;
    static const char *cantos[4] = { "superior esquerdo", "superior direito", "inferior esquerdo", "inferior direito" };
    g_ov->nBot = 0;
    float bx = x + pad, bl = larg - 2 * pad;
    botaoMenu(A_FPS, "Contador de FPS", g_fpsVisivel ? "ligado" : "desligado", bx, cy, bl, altBot, esc, W, H); cy += altBot + vao;
    botaoMenu(A_POS, "Posição do contador", cantos[opt_fpsPos & 3], bx, cy, bl, altBot, esc, W, H); cy += altBot + vao;
    botaoMenu(A_BACKUP, "Fazer backup do save agora", NULL, bx, cy, bl, altBot, esc, W, H); cy += altBot + vao;
    botaoMenu(A_FECHAR, "Voltar ao jogo", NULL, bx, cy, bl, altBot, esc, W, H); cy += altBot + vao;
    if (temMsg) { texto(g_msgMenu, x + pad, cy + lh * 0.15f, esc * 0.8f, COR_VERDE, W, H); cy += lh * 1.1f; }
    cp1252("Shift+F1 abre e fecha  ·  Esc fecha  ·  mouse, setas ou controle", t, sizeof t);
    texto(t, x + pad, cy + lh * 0.1f, esc * 0.62f, COR_CINZA, W, H);
}

// cursor do menu (o do Windows fica escondido: em tela cheia exclusiva ele nem sempre aparece)
static void montaCursor(float W, float H) {
    if (!g_ov->mouseVisivel) return;
    float e = H / 1080.0f * 0.85f; if (e < 0.5f) e = 0.5f;
    float x = g_ov->mx - 3 * e, y = g_ov->my - 3 * e;
    Glifo *c = &g_gl[1], *m = &g_gl[2];
    quad(x, y, x + CURSOR_W * e, y + CURSOR_H * e, c->u0, c->v0, c->u1, c->v1, COR_PRETO, W, H);
    quad(x, y, x + CURSOR_W * e, y + CURSOR_H * e, m->u0, m->v0, m->u1, m->v1, COR_BRANCO, W, H);
}

// monta em g_v (coordenadas -1..1) tudo o que o overlay mostra para uma tela W x H (igual em todas as APIs)
static void montaOverlay(float W, float H) {
    g_nv = 0;
    g_ov->W = W; g_ov->H = H;
    if (g_menuAberto) montaMenu(W, H);
    if (g_fpsVisivel) montaContador(W, H);
    if (g_menuAberto) montaCursor(W, H);
}

// algo para desenhar neste quadro?
static int overlayVisivel(void) { return g_fpsVisivel || g_menuAberto || g_abrirNoInicio; }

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

// ---------------------------------------------------------------- um menu só para a DLL e a camada Vulkan
#ifdef NIW_DLL
static int g_ovLigado;
static void atalhoQuadro(void) { confereAtalho(); }
#else
// camada Vulkan: se a niwinput.dll está no jogo (aberto pelo launcher ou anexado), usa o estado e os atalhos dela
typedef EstadoOv *(WINAPI *PNiwOvEstado)(void);
typedef void(WINAPI *PNiwOvAtalho)(void);
static PNiwOvAtalho g_atalhoDll;
static void atalhoQuadro(void) {
    if (!g_atalhoDll && (g_quadrosTotal & 63) == 1) {
        HMODULE m = GetModuleHandleW(L"niwinput.dll");
        PNiwOvEstado est = m ? (PNiwOvEstado)GetProcAddress(m, "NiwOvEstado") : NULL;
        PNiwOvAtalho at = m ? (PNiwOvAtalho)GetProcAddress(m, "NiwOvAtalho") : NULL;
        EstadoOv *e = est && at ? est() : NULL;
        if (e) { g_ov = e; g_atalhoDll = at; logf_("overlay: camada Vulkan usando o menu da niwinput.dll"); }
    }
    if (g_atalhoDll) g_atalhoDll(); else confereAtalho();
}
#endif
