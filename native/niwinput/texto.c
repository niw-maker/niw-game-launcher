// Niw Input — partes do overlay comuns à DLL (DirectX/OpenGL) e à camada Vulkan: contagem de quadros,
// atalhos (Shift+F2 contador, Shift+F1 menu), letras desenhadas pelo GDI numa textura, a caixa do contador
// e o menu dentro do jogo, como o da Steam: cursor próprio, botões com o mouse, teclado e controle, e o jogo
// sem receber nada enquanto o menu está aberto.
// Quem inclui precisa ter logf_() e envInt() antes. A DLL (niwinput.dll) define NIW_DLL: nela ficam também
// os ganchos que seguram a entrada do jogo (entrada.c) e o estado que a camada Vulkan usa junto.
#include <math.h>
#include "../niwescala/info.h" // canal do Niw Escala para o overlay (FPS na tela, geração de quadros)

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
    int nBot; float bot[12][4]; int acaoBot[12]; // 12 = máximo de botões na tela (o limite em registra usa o tamanho do vetor)
    // CUIDADO: campos novos só no fim da struct; a camada Vulkan (niwvk.dll, cópia que pode estar antiga) lê esta struct da niwinput.dll
    // o que é devolvido ao jogo quando o menu fecha
    HWND janela; POINT posAntes; RECT clipJogo; int temClip; HCURSOR cursorJogo; int cursorTrocado;
    // upscale com IA (Niw Escala): ligado, fator (0 = 1,5x, 1 = 2x) e a situação para mostrar no menu
    volatile LONG escala; int escalaFator; int escalaQuadros; char escalaMsg[240]; int escalaMsgCor; // cor: 0 normal, 1 aviso
    // "Abrir este jogo sempre assim": ligado, o launcher guarda o que o usuário escolhe aqui (contador, canto, upscale)
    int lembrar;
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
static int g_escalaAuto; // NIWINPUT_ESCALA: 0 não liga sozinho, 1 liga o upscale, 2 liga com geração de quadros (escala.c)
static int g_abrirNoInicio, g_testeClique = -1, g_mouseFixo; // testes: NIWINPUT_MENU=1 (menu aberto) e NIWINPUT_TESTE_CLIQUE=<botão>
static DWORD WINAPI pedeBackup(LPVOID p);
static void abreMenu(HWND w);

enum { A_FPS, A_BACKUP, A_FECHAR, A_ESCALA, A_FATOR0, A_FATOR1, A_QUADROS, A_CANTO0, A_LEMBRAR = A_CANTO0 + 4 }; // A_CANTO0..+3: canto do contador (0 sup. esq., 1 sup. dir., 2 inf. esq., 3 inf. dir.)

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
        // "Abrir este jogo sempre assim": o launcher manda o que o jogo guardou (contador e upscale nas próximas sessões)
        g_ov->lembrar = envInt(L"NIWINPUT_LEMBRAR", 0) != 0;
        g_ov->escalaFator = envInt(L"NIWINPUT_ESCALA_FATOR", g_ov->escalaFator) ? 1 : 0;
        g_escalaAuto = envInt(L"NIWINPUT_ESCALA", 0);
        // teste (fotos do menu): 1 = upscale ligado, 2 = upscale e geração de quadros ligados, sem chamar o launcher
        int te = envInt(L"NIWINPUT_TESTE_ESCALA", 0);
        if (te > 0) { g_ov->escala = 1; g_ov->escalaQuadros = te >= 2; }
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

// ---------------------------------------------------------------- canal do Niw Escala (memória compartilhada, só leitura)
// Enquanto o upscale está ligado, abre "Local\NiwEscalaInfo-<pid>" (tenta de novo só a cada 1 s) e devolve uma cópia dos dados
// se o niwescala está vivo (seq mudou nos últimos 2 s). O mapeamento, uma vez aberto, fica até o jogo fechar (36 bytes): assim
// nenhuma thread de desenho lê uma vista já solta, e um niwescala reiniciado (mesmo pid) cai no mesmo objeto.
// Várias threads de desenho (D3D + GL/Vulkan no mesmo jogo) passam aqui: a trava protege o estado; cada thread recebe a sua cópia.
static SRWLOCK g_infoTrava = SRWLOCK_INIT;
static HANDLE g_infoMap; static const NiwEscalaInfo *g_infoVista; static ULONGLONG g_infoTentou, g_infoMudou; static LONG g_infoSeq = -1;
static __declspec(thread) NiwEscalaInfo t_infoCopia;

static const NiwEscalaInfo *infoEscala(void) {
    ULONGLONG agora = GetTickCount64();
    const NiwEscalaInfo *r = NULL;
    AcquireSRWLockExclusive(&g_infoTrava);
    if (!g_ov->escala) g_infoSeq = -1; // ao religar, só vale depois que o seq andar (não mostra dado de um niwescala antigo)
    else {
        if (!g_infoVista && agora - g_infoTentou >= 1000) {
            g_infoTentou = agora;
            // NIWINPUT_TESTE_INFO=<pid>: teste, lê o canal de outro processo (um niwescala rodando em outro jogo de teste)
            WCHAR nome[64]; wsprintfW(nome, L"Local\\NiwEscalaInfo-%lu", (DWORD)envInt(L"NIWINPUT_TESTE_INFO", (int)GetCurrentProcessId()));
            HANDLE m = OpenFileMappingW(FILE_MAP_READ, FALSE, nome);
            const NiwEscalaInfo *v = m ? (const NiwEscalaInfo *)MapViewOfFile(m, FILE_MAP_READ, 0, 0, sizeof(NiwEscalaInfo)) : NULL;
            if (v) { g_infoMap = m; g_infoVista = v; g_infoSeq = -1; }
            else if (m) CloseHandle(m);
        }
        if (g_infoVista) {
            t_infoCopia = *g_infoVista;
            if (t_infoCopia.versao == NIW_INFO_VERSAO && t_infoCopia.seq != 0) {
                if (g_infoSeq == -1) { g_infoSeq = t_infoCopia.seq; g_infoMudou = 0; } // primeira leitura: espera o seq andar
                else if (t_infoCopia.seq != g_infoSeq) { g_infoSeq = t_infoCopia.seq; g_infoMudou = agora; }
                if (g_infoMudou && agora - g_infoMudou <= 2000) r = &t_infoCopia; // senão: niwescala parado ou fechado, dados velhos
            }
        }
    }
    ReleaseSRWLockExclusive(&g_infoTrava);
    return r;
}

// geração de quadros ativa agora (mostrando quadros criados)? devolve os dados, senão NULL
static const NiwEscalaInfo *infoGerando(void) {
    const NiwEscalaInfo *i = infoEscala();
    return i && i->gerando ? i : NULL;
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

// "Abrir este jogo sempre assim": manda ao launcher o estado de agora (contador, canto, upscale, quadros, fator) ou, com
// esquecer, o pedido para voltar ao padrão. Só ações do usuário chamam isto (falha automática do upscale não grava).
// Cada ação cria uma thread e duas podem chegar fora de ordem: o envio é serializado por uma trava e a thread lê o estado
// ATUAL dentro dela (não o do clique), então o último envio leva sempre o estado mais novo.
static SRWLOCK g_lembraTrava = SRWLOCK_INIT;
static DWORD WINAPI mandaLembrar(LPVOID p) {
    (void)p;
    char pedido[96], resp[64];
    AcquireSRWLockExclusive(&g_lembraTrava);
    if (!g_ov->lembrar) sprintf_s(pedido, sizeof pedido, "lembra %d 0\n", g_idJogo);
    else sprintf_s(pedido, sizeof pedido, "lembra %d 1 %d %d %d %d %d\n", g_idJogo, g_fpsVisivel ? 1 : 0, opt_fpsPos & 3, g_ov->escala ? 1 : 0, g_ov->escalaQuadros ? 1 : 0, g_ov->escalaFator ? 1 : 0);
    falaLauncher(pedido, resp, sizeof resp);
    ReleaseSRWLockExclusive(&g_lembraTrava);
    return 0;
}
static void guardaEscolhas(int esquecer) {
    if (!g_idJogo || (!esquecer && !g_ov->lembrar)) return;
    HANDLE t = CreateThread(NULL, 0, mandaLembrar, NULL, 0, NULL);
    if (t) CloseHandle(t);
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
static void escalaLiga(int liga);    // escala.c: tira o jogo da tela cheia, diminui a janela e chama o Niw Escala
#else
static void menuMudou(int aberto) { (void)aberto; }
// camada Vulkan sem a niwinput.dll no jogo: quem muda a janela e chama o Niw Escala é a DLL
static void escalaLiga(int liga) { (void)liga; cp1252("O upscale precisa do Niw Input no jogo: abra o jogo pelo launcher (ou com o launcher aberto).", g_ov->escalaMsg, sizeof g_ov->escalaMsg); g_ov->escalaMsgCor = 1; }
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
    guardaEscolhas(0);
}

static void acaoMenu(int a) {
    if (a == A_FPS) trocaFps();
    else if (a >= A_CANTO0 && a <= A_CANTO0 + 3) {
        opt_fpsPos = a - A_CANTO0;
        if (!g_fpsVisivel) InterlockedExchange(&g_fpsVisivel, 1);
        HANDLE t = CreateThread(NULL, 0, guardaPosicao, (LPVOID)(INT_PTR)opt_fpsPos, 0, NULL); if (t) CloseHandle(t);
        logf_("overlay: contador de FPS no canto %d", opt_fpsPos);
        guardaEscolhas(0);
    } else if (a == A_BACKUP) {
        if (!g_idJogo) mensagemMenu("Backup só para jogos da biblioteca do launcher");
        else { HANDLE t = CreateThread(NULL, 0, pedeBackup, NULL, 0, NULL); if (t) CloseHandle(t); }
    } else if (a == A_FECHAR) fechaMenu();
    else if (a == A_ESCALA) { escalaLiga(!g_ov->escala); guardaEscolhas(0); }
    else if (a == A_FATOR0 || a == A_FATOR1) { int f = a - A_FATOR0; if (f != g_ov->escalaFator) { g_ov->escalaFator = f; if (g_ov->escala) escalaLiga(1); guardaEscolhas(0); } }
    else if (a == A_QUADROS) { if (!g_ov->escala) return; /* trava: precisa do upscale ligado */ g_ov->escalaQuadros = !g_ov->escalaQuadros; if (g_ov->escala) escalaLiga(1); guardaEscolhas(0); } // reaplica: o launcher reinicia o Niw Escala com o valor novo
    else if (a == A_LEMBRAR) {
        if (!g_idJogo) { mensagemMenu("Só para jogos da biblioteca do launcher"); return; }
        g_ov->lembrar = !g_ov->lembrar;
        if (g_ov->lembrar) { guardaEscolhas(0); mensagemMenu("Este jogo vai abrir sempre assim"); }
        else { guardaEscolhas(1); mensagemMenu("O jogo volta a abrir com o padrão"); }
        logf_("overlay: abrir este jogo sempre assim %s", g_ov->lembrar ? "ligado" : "desligado");
    }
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
            if (s.lx < -16000) b |= 0x0004;
            if (s.lx > 16000) b |= 0x0008;
        } else ligados &= ~(1 << i);
    }
    return b;
}

// a cada quadro: atalhos, mouse, teclado e controle do menu (veja confereAtalho)
static void confereAtalhoDentro(void) {
    static int aF2, aF1, a1, a2, aEsc, aCima, aBaixo, aTab, aEnter, aEspaco, aMouse, aEsq, aDir;
    static WORD padAntes; static float mxAntes = -1, myAntes = -1;
    int shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
    int f2 = teclaNova(VK_F2, &aF2), f1 = teclaNova(VK_F1, &aF1), um = teclaNova('1', &a1), dois = teclaNova('2', &a2), esc = teclaNova(VK_ESCAPE, &aEsc);
    int cima = teclaNova(VK_UP, &aCima) | teclaNova(VK_LEFT, &aEsq), baixo = teclaNova(VK_DOWN, &aBaixo) | teclaNova(VK_RIGHT, &aDir), tab = teclaNova(VK_TAB, &aTab);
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
    if (padNovo & 0x0005) cima = 1;  // direcional para cima ou para a esquerda
    if (padNovo & 0x000A) baixo = 1; // para baixo ou para a direita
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

// ---------------------------------------------------------------- letras e ícones (desenhados pelo GDI numa textura)
// Segoe UI em negrito e normal (ASCII e as letras acentuadas do Windows-1252), ícones do Windows (Segoe Fluent
// Icons / Segoe MDL2 Assets), um círculo liso (cantos arredondados, bolinha da chave) e o cursor em seta
#define ATLAS_W 1024
#define ATLAS_H 1024
typedef struct { float u0, u1, v0, v1, larg; } Glifo;
typedef struct { Glifo g[256]; float alt; } Fonte;
static Fonte g_neg, g_reg;
enum { IC_FPS, IC_NUVEM, IC_ENVIAR, IC_VOLTAR, IC_TELA, IC_ESCALA, N_ICONES };
static const WCHAR ICONES[N_ICONES] = { 0xE9D9, 0xE753, 0xE898, 0xE768, 0xE7F4, 0xE740 }; // velocímetro, nuvem, enviar, jogar, tela, tela cheia
static Glifo g_ic[N_ICONES], g_disco, g_seta[2];
static float g_altIcone, g_uBranco, g_vBranco;
#define CURSOR_W 34
#define CURSOR_H 46
#define DISCO 64

static void fonteNoAtlas(HDC dc, Fonte *fo, int tam, int peso, int *y) {
    HFONT f = CreateFontW(-tam, 0, 0, 0, peso, 0, 0, 0, DEFAULT_CHARSET, 0, 0, ANTIALIASED_QUALITY, 0, L"Segoe UI");
    HGDIOBJ velha = SelectObject(dc, f);
    TEXTMETRICW tm; GetTextMetricsW(dc, &tm);
    fo->alt = (float)tm.tmHeight;
    int x = 2, alt = tm.tmHeight + 4;
    for (int c = 32; c < 256; c++) {
        if (c >= 127 && c < 160) continue;
        char b = (char)c; WCHAR w;
        MultiByteToWideChar(1252, 0, &b, 1, &w, 1);
        SIZE s; GetTextExtentPoint32W(dc, &w, 1, &s);
        if (x + s.cx + 4 > ATLAS_W) { x = 2; *y += alt; }
        TextOutW(dc, x, *y, &w, 1);
        Glifo *g = &fo->g[c];
        g->u0 = (float)x / ATLAS_W; g->u1 = (float)(x + s.cx) / ATLAS_W;
        g->v0 = (float)*y / ATLAS_H; g->v1 = (float)(*y + tm.tmHeight) / ATLAS_H; g->larg = (float)s.cx;
        x += s.cx + 4;
    }
    *y += alt;
    SelectObject(dc, velha); DeleteObject(f);
}

static void guardaGlifo(Glifo *g, int x, int y, int w, int h) {
    g->u0 = (float)x / ATLAS_W; g->u1 = (float)(x + w) / ATLAS_W; g->v0 = (float)y / ATLAS_H; g->v1 = (float)(y + h) / ATLAS_H; g->larg = (float)w;
}

static BYTE *criaAtlas(void) {
    HDC dc = CreateCompatibleDC(NULL);
    BITMAPINFO bi; memset(&bi, 0, sizeof bi);
    bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER); bi.bmiHeader.biWidth = ATLAS_W; bi.bmiHeader.biHeight = -ATLAS_H;
    bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32;
    void *bits = NULL;
    HBITMAP bmp = CreateDIBSection(dc, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
    if (!bmp) { DeleteDC(dc); return NULL; }
    HGDIOBJ velhoBmp = SelectObject(dc, bmp);
    SetTextColor(dc, RGB(255, 255, 255)); SetBkMode(dc, TRANSPARENT);
    int y = 2;
    fonteNoAtlas(dc, &g_neg, 40, FW_BOLD, &y);
    fonteNoAtlas(dc, &g_reg, 32, FW_NORMAL, &y);
    // ícones: Segoe Fluent Icons (Windows 11) ou Segoe MDL2 Assets (Windows 10), mesmos códigos
    HFONT fi = CreateFontW(-48, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, ANTIALIASED_QUALITY, 0, L"Segoe Fluent Icons");
    HGDIOBJ velha = SelectObject(dc, fi);
    WCHAR face[64] = L""; GetTextFaceW(dc, 64, face);
    if (lstrcmpiW(face, L"Segoe Fluent Icons")) {
        SelectObject(dc, velha); DeleteObject(fi);
        fi = CreateFontW(-48, 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0, ANTIALIASED_QUALITY, 0, L"Segoe MDL2 Assets");
        SelectObject(dc, fi);
    }
    TEXTMETRICW tm; GetTextMetricsW(dc, &tm);
    g_altIcone = (float)tm.tmHeight;
    int x = 2;
    for (int i = 0; i < N_ICONES; i++) {
        SIZE s; GetTextExtentPoint32W(dc, &ICONES[i], 1, &s);
        TextOutW(dc, x, y, &ICONES[i], 1);
        guardaGlifo(&g_ic[i], x, y, s.cx, tm.tmHeight);
        x += s.cx + 6;
    }
    SelectObject(dc, velha); DeleteObject(fi);
    // quadradinho branco: fundo das caixas
    RECT r = { x + 8, y, x + 16, y + 8 }; FillRect(dc, &r, (HBRUSH)GetStockObject(WHITE_BRUSH));
    g_uBranco = (x + 12.0f) / ATLAS_W; g_vBranco = (y + 4.0f) / ATLAS_H;
    int xDisco = x + 30, yDisco = y;
    guardaGlifo(&g_disco, xDisco, yDisco, DISCO, DISCO);
    y += tm.tmHeight + 6 > DISCO + 4 ? tm.tmHeight + 6 : DISCO + 4;
    // cursor em seta, com a ponta em (3,3) de cada célula: contorno (seta engordada) e miolo
    HPEN caneta = CreatePen(PS_SOLID, 5, RGB(255, 255, 255));
    HGDIOBJ velhaCaneta = SelectObject(dc, caneta), velhoPincel = SelectObject(dc, GetStockObject(WHITE_BRUSH));
    for (int k = 0; k < 2; k++) {
        int cx = 20 + k * (CURSOR_W + 8), cy = y;
        static const POINT seta[7] = { { 0, 0 }, { 0, 34 }, { 8, 26 }, { 14, 39 }, { 19, 37 }, { 13, 25 }, { 24, 25 } };
        POINT p[7]; for (int i = 0; i < 7; i++) { p[i].x = cx + 3 + seta[i].x; p[i].y = cy + 3 + seta[i].y; }
        SelectObject(dc, k == 0 ? (HGDIOBJ)caneta : GetStockObject(NULL_PEN));
        Polygon(dc, p, 7);
        guardaGlifo(&g_seta[k], cx, cy, CURSOR_W, CURSOR_H);
    }
    SelectObject(dc, velhaCaneta); SelectObject(dc, velhoPincel); DeleteObject(caneta);
    GdiFlush();
    BYTE *rgba = (BYTE *)malloc(ATLAS_W * ATLAS_H * 4);
    if (rgba) {
        const BYTE *src = (const BYTE *)bits;
        for (int i = 0; i < ATLAS_W * ATLAS_H; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 255; rgba[i * 4 + 3] = src[i * 4 + 1]; }
        // círculo liso (borda suavizada pela distância ao centro)
        for (int dy = 0; dy < DISCO; dy++) for (int dx = 0; dx < DISCO; dx++) {
            float ex = dx + 0.5f - DISCO / 2.0f, ey = dy + 0.5f - DISCO / 2.0f;
            float a = DISCO / 2.0f - sqrtf(ex * ex + ey * ey) + 0.5f;
            rgba[((yDisco + dy) * ATLAS_W + xDisco + dx) * 4 + 3] = (BYTE)(a <= 0 ? 0 : a >= 1 ? 255 : a * 255);
        }
    }
    SelectObject(dc, velhoBmp);
    DeleteObject(bmp); DeleteDC(dc);
    return rgba;
}

// o atlas é feito uma vez e reaproveitado (Direct3D 9/11/12, OpenGL e Vulkan)
static BYTE *g_atlas;
static BYTE *pegaAtlas(void) { if (!g_atlas) g_atlas = criaAtlas(); return g_atlas; }

typedef struct { float x, y, u, v, r, g, b, a; } Vertice;
#define MAX_VERT (6 * 1500)

// ---------------------------------------------------------------- formas e texto
static int g_nv;
static Vertice g_v[MAX_VERT];
static float g_W, g_H; // tela do quadro que está sendo montado
static float g_barraCima, g_barraBaixo; // com o menu aberto, o contador fica entre as barras dele

static void quad(float x0, float y0, float x1, float y1, float u0, float v0, float u1, float v1, const float *c) {
    if (g_nv + 6 > MAX_VERT) return;
    float X0 = x0 / g_W * 2 - 1, X1 = x1 / g_W * 2 - 1, Y0 = 1 - y0 / g_H * 2, Y1 = 1 - y1 / g_H * 2;
    Vertice q[6] = {
        { X0, Y0, u0, v0, c[0], c[1], c[2], c[3] }, { X1, Y0, u1, v0, c[0], c[1], c[2], c[3] }, { X0, Y1, u0, v1, c[0], c[1], c[2], c[3] },
        { X1, Y0, u1, v0, c[0], c[1], c[2], c[3] }, { X1, Y1, u1, v1, c[0], c[1], c[2], c[3] }, { X0, Y1, u0, v1, c[0], c[1], c[2], c[3] },
    };
    memcpy(&g_v[g_nv], q, sizeof q); g_nv += 6;
}
static void quadG(const Glifo *g, float x0, float y0, float x1, float y1, const float *c) { quad(x0, y0, x1, y1, g->u0, g->v0, g->u1, g->v1, c); }
static void caixa(float x0, float y0, float x1, float y1, const float *c) { quad(x0, y0, x1, y1, g_uBranco, g_vBranco, g_uBranco, g_vBranco, c); }

// retângulo de cantos arredondados (miolo + lados + quartos do círculo)
static void arredondado(float x0, float y0, float x1, float y1, float r, const float *c) {
    if (r * 2 > x1 - x0) r = (x1 - x0) / 2;
    if (r * 2 > y1 - y0) r = (y1 - y0) / 2;
    float um = (g_disco.u0 + g_disco.u1) / 2, vm = (g_disco.v0 + g_disco.v1) / 2;
    caixa(x0 + r, y0, x1 - r, y1, c);
    caixa(x0, y0 + r, x0 + r, y1 - r, c); caixa(x1 - r, y0 + r, x1, y1 - r, c);
    quad(x0, y0, x0 + r, y0 + r, g_disco.u0, g_disco.v0, um, vm, c);
    quad(x1 - r, y0, x1, y0 + r, um, g_disco.v0, g_disco.u1, vm, c);
    quad(x0, y1 - r, x0 + r, y1, g_disco.u0, vm, um, g_disco.v1, c);
    quad(x1 - r, y1 - r, x1, y1, um, vm, g_disco.u1, g_disco.v1, c);
}

// texto em Windows-1252 com altura px; devolve onde terminou
static float largura(const Fonte *f, const char *s, float px) { float w = 0, e = px / f->alt; for (; *s; s++) w += f->g[(unsigned char)*s].larg * e; return w; }
static float escreve(const Fonte *f, const char *s, float x, float y, float px, const float *c) {
    float e = px / f->alt;
    for (; *s; s++) {
        const Glifo *g = &f->g[(unsigned char)*s];
        if (g->larg <= 0) continue;
        quadG(g, x, y, x + g->larg * e, y + px, c);
        x += g->larg * e;
    }
    return x;
}
// o mesmo, com texto em UTF-8 (o escrito no código)
static float escreveU(const Fonte *f, const char *utf8, float x, float y, float px, const float *c) { char t[256]; cp1252(utf8, t, sizeof t); return escreve(f, t, x, y, px, c); }
static float larguraU(const Fonte *f, const char *utf8, float px) { char t[256]; cp1252(utf8, t, sizeof t); return largura(f, t, px); }
// texto (Windows-1252) quebrado em linhas que cabem na largura, até maxLinhas
static void paragrafo(const Fonte *f, const char *s, float x, float y, float larg, float px, const float *c, int maxLinhas) {
    char linha[256];
    for (int n = 0; *s && n < maxLinhas; n++) {
        int fim = 0, ultimoEspaco = -1;
        for (int i = 0; s[i] && i < 255; i++) {
            if (s[i] == ' ') ultimoEspaco = i;
            memcpy(linha, s, i + 1); linha[i + 1] = 0;
            if (largura(f, linha, px) > larg) break;
            fim = i + 1;
        }
        if (s[fim] && ultimoEspaco > 0 && ultimoEspaco < fim) fim = ultimoEspaco; // quebra no espaço
        if (fim <= 0) fim = 1;
        memcpy(linha, s, fim); linha[fim] = 0;
        escreve(f, linha, x, y + n * px * 1.3f, px, c);
        s += fim;
        while (*s == ' ') s++;
    }
}
static void icone(int i, float x, float y, float px, const float *c) { const Glifo *g = &g_ic[i]; quadG(g, x, y, x + g->larg * px / g_altIcone, y + px, c); }

static const float COR_VERDE[4] = { 0.64f, 0.90f, 0.21f, 1 }, COR_BRANCO[4] = { 1, 1, 1, 1 }, COR_CINZA[4] = { 0.75f, 0.75f, 0.78f, 1 },
    COR_FUNDO[4] = { 0, 0, 0, 0.6f }, COR_ROSA[4] = { 0.96f, 0.45f, 0.71f, 1 }, COR_PRETO[4] = { 0, 0, 0, 0.9f },
    // menu
    COR_VEU[4] = { 0.02f, 0.03f, 0.05f, 0.78f }, COR_BARRA[4] = { 0.06f, 0.07f, 0.10f, 0.97f }, COR_CARTAO[4] = { 0.10f, 0.12f, 0.16f, 0.97f },
    COR_LINHA[4] = { 1, 1, 1, 0.07f }, COR_TITULO[4] = { 0.56f, 0.63f, 0.72f, 1 }, COR_APAGADO[4] = { 0.30f, 0.33f, 0.38f, 1 },
    COR_BOTAO[4] = { 1, 1, 1, 0.08f }, COR_BOTAO_FOCO[4] = { 1, 1, 1, 0.18f }, COR_ROSA_FRACO[4] = { 0.96f, 0.45f, 0.71f, 0.30f },
    COR_ROSA_FOCO[4] = { 1.0f, 0.58f, 0.80f, 1 }, COR_AVISO[4] = { 1.0f, 0.76f, 0.30f, 1 },
    COR_CHAVE_OFF[4] = { 0.18f, 0.20f, 0.24f, 0.55f }, COR_KNOB_OFF[4] = { 0.6f, 0.62f, 0.66f, 0.45f };

static void montaContador(void) {
    float px = g_H / 45.0f; if (px < 14) px = 14;
    char num[16], ms[48];
    const NiwEscalaInfo *ger = infoGerando();
    if (ger) {
        // com a geração de quadros, o número é o FPS da TELA; o resto mostra de onde vem
        sprintf_s(num, sizeof num, "%d", (int)(ger->fpsTela + 0.5f));
        sprintf_s(ms, sizeof ms, "  %d reais + %d criados", (int)(ger->fpsJogo + 0.5f), (int)(ger->fpsCriados + 0.5f));
    } else {
        if (g_fps > 0) sprintf_s(num, sizeof num, "%d", (int)(g_fps + 0.5f)); else strcpy_s(num, sizeof num, "--");
        if (g_ms > 0) sprintf_s(ms, sizeof ms, "  %.1f ms", g_ms); else ms[0] = 0;
    }
    float pad = px * 0.28f, larg = largura(&g_neg, num, px) + largura(&g_neg, " FPS", px) + largura(&g_neg, ms, px * 0.8f);
    float margem = px / 3;
    float x = (opt_fpsPos & 1) ? g_W - margem - larg - 2 * pad : margem;
    float y = (opt_fpsPos & 2) ? g_H - g_barraBaixo - margem - px - 2 * pad : g_barraCima + margem;
    arredondado(x, y, x + larg + 2 * pad, y + px + 2 * pad, pad, COR_FUNDO);
    float cx = escreve(&g_neg, num, x + pad, y + pad, px, COR_VERDE);
    cx = escreve(&g_neg, " FPS", cx, y + pad, px, COR_BRANCO);
    escreve(&g_neg, ms, cx, y + pad + px * 0.12f, px * 0.8f, COR_CINZA);
}

static void horasTxt(int min, char *s, int tam) {
    if (min < 60) sprintf_s(s, tam, "%d min", min);
    else sprintf_s(s, tam, "%dh %02dmin", min / 60, min % 60);
}

// área clicável do menu; devolve se ela está em destaque (mouse em cima, setas ou controle)
static int registra(int acao, float x0, float y0, float x1, float y1) {
    int i = g_ov->nBot;
    if (i >= (int)(sizeof g_ov->bot / sizeof g_ov->bot[0])) return 0;
    float *b = g_ov->bot[i];
    b[0] = x0; b[1] = y0; b[2] = x1; b[3] = y1;
    g_ov->acaoBot[i] = acao; g_ov->nBot = i + 1;
    return g_ov->foco == i;
}

// botão em pílula com ícone e texto centralizados
static void pilula(int acao, int ic, const char *utf8, float x0, float y0, float x1, float y1, int forte, float s) {
    int foco = registra(acao, x0, y0, x1, y1);
    arredondado(x0, y0, x1, y1, 8 * s, forte ? (foco ? COR_ROSA_FOCO : COR_ROSA) : (foco ? COR_BOTAO_FOCO : COR_BOTAO));
    float px = 20 * s, pi = 22 * s, larg = larguraU(&g_neg, utf8, px) + (ic >= 0 ? pi + 10 * s : 0);
    float x = (x0 + x1 - larg) / 2, cy = (y0 + y1) / 2;
    const float *cor = forte ? COR_PRETO : COR_BRANCO;
    if (ic >= 0) { icone(ic, x, cy - pi / 2, pi, cor); x += pi + 10 * s; }
    escreveU(&g_neg, utf8, x, cy - px * 0.62f, px, cor);
}

// chave liga/desliga
static void chave(int acao, int ligada, float x, float y, float s) {
    float w = 54 * s, h = 30 * s, k = h - 8 * s;
    int foco = registra(acao, x - 6 * s, y - 6 * s, x + w + 6 * s, y + h + 6 * s);
    if (foco) arredondado(x - 4 * s, y - 4 * s, x + w + 4 * s, y + h + 4 * s, h, COR_ROSA_FRACO);
    arredondado(x, y, x + w, y + h, h / 2, ligada ? COR_ROSA : COR_APAGADO);
    float kx = ligada ? x + w - 4 * s - k : x + 4 * s;
    quadG(&g_disco, kx, y + 4 * s, kx + k, y + 4 * s + k, COR_BRANCO);
}

// cartão com título (como os painéis do overlay da Steam)
static void cartao(float x, float y, float w, float h, int ic, const char *titulo, float s) {
    arredondado(x, y, x + w, y + h, 12 * s, COR_CARTAO);
    float p = 24 * s;
    icone(ic, x + p, y + 20 * s, 22 * s, COR_TITULO);
    escreveU(&g_neg, titulo, x + p + 34 * s, y + 19 * s, 19 * s, COR_TITULO);
    caixa(x + p, y + 56 * s, x + w - p, y + 56 * s + (s < 1 ? 1 : s), COR_LINHA);
}

// tecla desenhada (dica de atalho na barra de baixo)
static float tecla(const char *t, float x, float y, float s) {
    float px = 17 * s, w = larguraU(&g_neg, t, px) + 18 * s;
    arredondado(x, y, x + w, y + 30 * s, 6 * s, COR_BOTAO_FOCO);
    escreveU(&g_neg, t, x + 9 * s, y + 15 * s - px * 0.62f, px, COR_BRANCO);
    return x + w;
}

// menu (Shift+F1) em tela cheia: barra de cima com o jogo e o relógio, cartões no meio, barra de baixo
static void montaMenu(void) {
    float W = g_W, H = g_H, s = H / 1080.0f;
    if (s < 0.75f) s = 0.75f;
    if (s * 1450 > W) s = W / 1450; // tela estreita: os três cartões cabem na largura
    g_ov->nBot = 0;
    char t[200], h1[48], h2[48];
    caixa(0, 0, W, H, COR_VEU);

    // barra de cima
    float bt = 96 * s, m = 44 * s, bb = 84 * s;
    g_barraCima = bt; g_barraBaixo = bb;
    caixa(0, 0, W, bt, COR_BARRA);
    caixa(0, bt - 2 * s, W, bt, COR_LINHA);
    escreveU(&g_neg, "NIW GAME LAUNCHER", m, 16 * s, 15 * s, COR_ROSA);
    const char *nome = g_nomeJogo[0] ? g_nomeJogo : "Jogo";
    escreve(&g_neg, nome, m, 38 * s, 38 * s, COR_BRANCO);
    SYSTEMTIME st; GetLocalTime(&st);
    sprintf_s(t, sizeof t, "%02d:%02d", st.wHour, st.wMinute);
    escreve(&g_neg, t, W - m - largura(&g_neg, t, 40 * s), 12 * s, 40 * s, COR_BRANCO);
    int sessao = g_inicioSessao ? (int)((GetTickCount64() - g_inicioSessao) / 60000) : 0;
    horasTxt(sessao, h1, sizeof h1); horasTxt(g_minutosAntes + sessao, h2, sizeof h2);
    sprintf_s(t, sizeof t, "Nesta sessão: %s   ·   Total: %s", h1, h2);
    escreveU(&g_reg, t, W - m - larguraU(&g_reg, t, 19 * s), 58 * s, 19 * s, COR_TITULO);

    // cartões
    float cw = 440 * s, ch = 372 * s, vao = 28 * s;
    float x0 = (W - 3 * cw - 2 * vao) / 2, y0 = bt + (H - bt - bb - ch) / 2, p = 24 * s;
    // desempenho: FPS agora, chave do contador e o canto dele
    cartao(x0, y0, cw, ch, IC_FPS, "DESEMPENHO", s);
    const NiwEscalaInfo *ger = infoGerando();
    if (ger) sprintf_s(t, sizeof t, "%d", (int)(ger->fpsTela + 0.5f));
    else if (g_fps > 0) sprintf_s(t, sizeof t, "%d", (int)(g_fps + 0.5f)); else strcpy_s(t, sizeof t, "--");
    float fx = escreve(&g_neg, t, x0 + p, y0 + 72 * s, 64 * s, COR_VERDE);
    escreve(&g_neg, " FPS", fx, y0 + 98 * s, 30 * s, COR_BRANCO);
    if (ger) {
        sprintf_s(t, sizeof t, "%d reais + %d criados (geração de quadros)", (int)(ger->fpsJogo + 0.5f), (int)(ger->fpsCriados + 0.5f));
        char u[200]; cp1252(t, u, sizeof u);
        float px = 18 * s, cabe = cw - 2 * p, l = largura(&g_reg, u, px);
        if (l > cabe) px *= cabe / l;
        escreve(&g_reg, u, x0 + p, y0 + 142 * s, px, COR_TITULO);
    } else if (g_ms > 0) { sprintf_s(t, sizeof t, "%.1f ms por quadro", g_ms); escreve(&g_reg, t, x0 + p, y0 + 142 * s, 18 * s, COR_TITULO); }
    float ly = y0 + 196 * s;
    escreveU(&g_reg, "Mostrar o FPS na tela", x0 + p, ly + 2 * s, 21 * s, COR_BRANCO);
    chave(A_FPS, g_fpsVisivel, x0 + cw - p - 54 * s, ly, s);
    ly += 66 * s;
    escreveU(&g_reg, "Canto do contador", x0 + p, ly + 6 * s, 21 * s, COR_BRANCO);
    for (int k = 0; k < 4; k++) {
        // telinha com o canto marcado
        float mw = 44 * s, mh = 30 * s, mx = x0 + cw - p - (4 - k) * mw - (3 - k) * 8 * s, my = ly;
        int sel = opt_fpsPos == k, foco = registra(A_CANTO0 + k, mx - 3 * s, my - 3 * s, mx + mw + 3 * s, my + mh + 3 * s);
        arredondado(mx, my, mx + mw, my + mh, 5 * s, sel ? COR_ROSA_FRACO : foco ? COR_BOTAO_FOCO : COR_BOTAO);
        float dw = 14 * s, dh = 8 * s, dx = (k & 1) ? mx + mw - 5 * s - dw : mx + 5 * s, dy = (k & 2) ? my + mh - 5 * s - dh : my + 5 * s;
        arredondado(dx, dy, dx + dw, dy + dh, 2 * s, sel ? COR_ROSA : COR_TITULO);
    }

    // save: backup na hora
    float x1 = x0 + cw + vao;
    cartao(x1, y0, cw, ch, IC_NUVEM, "SAVE NA NUVEM", s);
    escreveU(&g_reg, "Faz o backup do save agora e envia", x1 + p, y0 + 80 * s, 20 * s, COR_BRANCO);
    escreveU(&g_reg, "para o Google Drive e o servidor.", x1 + p, y0 + 108 * s, 20 * s, COR_BRANCO);
    pilula(A_BACKUP, IC_ENVIAR, "Fazer backup agora", x1 + p, y0 + 176 * s, x1 + cw - p, y0 + 230 * s, 1, s);
    if (g_msgMenu[0] && GetTickCount64() - g_msgQuando < 10000) {
        float px = 18 * s, cabe = cw - 2 * p, l = largura(&g_reg, g_msgMenu, px);
        if (l > cabe) px *= cabe / l;
        escreve(&g_reg, g_msgMenu, x1 + p, y0 + 262 * s, px, COR_VERDE);
    }

    // upscale com IA: a imagem do jogo menor, aumentada pelo Niw Escala
    float x2 = x1 + cw + vao;
    cartao(x2, y0, cw, ch, IC_ESCALA, "UPSCALE COM IA", s);
    ly = y0 + 72 * s;
    escreveU(&g_reg, "Aumentar a imagem do jogo", x2 + p, ly + 2 * s, 21 * s, COR_BRANCO);
    chave(A_ESCALA, g_ov->escala != 0, x2 + cw - p - 54 * s, ly, s);
    ly += 52 * s;
    if (g_ov->escala) {
        escreveU(&g_reg, "Gerar quadros (2x FPS)", x2 + p, ly + 2 * s, 21 * s, COR_BRANCO);
        chave(A_QUADROS, g_ov->escalaQuadros != 0, x2 + cw - p - 54 * s, ly, s);
    } else {
        // trava: sem o upscale ligado a chave fica apagada e não recebe clique (nem foco do teclado/controle)
        escreveU(&g_reg, "Gerar quadros (2x FPS)", x2 + p, ly - 6 * s, 21 * s, COR_TITULO);
        escreveU(&g_reg, "Ligue o upscale primeiro", x2 + p, ly + 20 * s, 15 * s, COR_APAGADO);
        float w = 54 * s, h = 30 * s, k = h - 8 * s, cx = x2 + cw - p - w;
        arredondado(cx, ly, cx + w, ly + h, h / 2, COR_CHAVE_OFF);
        quadG(&g_disco, cx + 4 * s, ly + 4 * s, cx + 4 * s + k, ly + 4 * s + k, COR_KNOB_OFF);
    }
    ly += 52 * s;
    escreveU(&g_reg, "Resolução do jogo", x2 + p, ly, 18 * s, COR_TITULO);
    ly += 28 * s;
    {
        // tamanhos a partir do monitor do jogo
        MONITORINFO mi = { sizeof mi }; int mw = 1920, mh = 1080;
        if (g_ov->janela && GetMonitorInfoW(MonitorFromWindow(g_ov->janela, MONITOR_DEFAULTTONEAREST), &mi)) { mw = mi.rcMonitor.right - mi.rcMonitor.left; mh = mi.rcMonitor.bottom - mi.rcMonitor.top; }
        static const char *nomes[2] = { "Qualidade", "Desempenho" };
        static const float fat[2] = { 1.5f, 2.0f };
        float bw = (cw - 2 * p - 12 * s) / 2;
        for (int k = 0; k < 2; k++) {
            float bx = x2 + p + k * (bw + 12 * s), by = ly;
            int sel = g_ov->escalaFator == k, foco = registra(A_FATOR0 + k, bx, by, bx + bw, by + 58 * s);
            arredondado(bx, by, bx + bw, by + 58 * s, 8 * s, sel ? COR_ROSA_FRACO : foco ? COR_BOTAO_FOCO : COR_BOTAO);
            escreveU(&g_neg, nomes[k], bx + 14 * s, by + 8 * s, 19 * s, sel ? COR_ROSA_FOCO : COR_BRANCO);
            sprintf_s(t, sizeof t, "%dx%d", ((int)(mw / fat[k])) & ~1, ((int)(mh / fat[k])) & ~1);
            escreve(&g_reg, t, bx + 14 * s, by + 32 * s, 17 * s, COR_TITULO);
        }
        ly += 72 * s;
    }
    // situação (ligado, aviso do que fazer no jogo, etc.), em até 4 linhas
    // + a situação da geração de quadros (pedida, mas parada), em laranja
    char motivo[320]; motivo[0] = 0;
    if (g_ov->escala && g_ov->escalaQuadros) {
        const NiwEscalaInfo *in = infoEscala();
        if (in) switch (in->motivo) {
        case NIW_MOTIVO_RAPIDO: {
            int hz = (int)(in->hzMonitor + 0.5f), lim = (int)floorf(in->hzMonitor / 2 / 1.05f);
            sprintf_s(motivo, sizeof motivo, "Geração parada: o jogo faz %d FPS e o dobro não cabe no monitor de %dHz. Limite o FPS do jogo a %d ou menos.", (int)(in->fpsJogo + 0.5f), hz, lim);
            break; }
        case NIW_MOTIVO_PESADA: strcpy_s(motivo, sizeof motivo, "Geração parada: a placa demorou demais para criar os quadros."); break;
        case NIW_MOTIVO_MEDINDO: strcpy_s(motivo, sizeof motivo, "Geração aguardando: medindo o FPS do jogo..."); break;
        case NIW_MOTIVO_INDISP: strcpy_s(motivo, sizeof motivo, "Geração de quadros indisponível nesta placa."); break;
        }
    }
    if (motivo[0]) {
        char u[320]; cp1252(motivo, u, sizeof u);
        // aviso do launcher (Modo janela etc.) tem prioridade, em 2 linhas; a mensagem de "ligado" cede lugar à situação
        int mostraMsg = g_ov->escalaMsg[0] && g_ov->escalaMsgCor;
        if (mostraMsg) paragrafo(&g_reg, g_ov->escalaMsg, x2 + p, ly, cw - 2 * p, 17 * s, COR_AVISO, 2);
        paragrafo(&g_reg, u, x2 + p, ly + (mostraMsg ? 48 * s : 0), cw - 2 * p, 17 * s, COR_AVISO, mostraMsg ? 2 : 4);
    } else if (g_ov->escalaMsg[0]) paragrafo(&g_reg, g_ov->escalaMsg, x2 + p, ly, cw - 2 * p, 17 * s, g_ov->escalaMsgCor ? COR_AVISO : COR_VERDE, 4);

    // barra de baixo: atalhos e voltar ao jogo
    caixa(0, H - bb, W, H, COR_BARRA);
    caixa(0, H - bb, W, H - bb + 2 * s, COR_LINHA);
    float ty = H - bb + 27 * s, tx = m;
    // à direita, antes da pílula: "Abrir este jogo sempre assim" + chave (só jogos da biblioteca). Se as dicas não couberem
    // ao lado, a dica "ou Esc" some.
    float pilX = W - m - 250 * s, limite = pilX - 20 * s, chX = 0, txtX = 0;
    if (g_idJogo) {
        chX = pilX - 32 * s - 54 * s;
        txtX = chX - 18 * s - larguraU(&g_reg, "Abrir este jogo sempre assim", 20 * s);
        limite = txtX - 24 * s;
    }
    float kw = 18 * s, larguraDicas = 2 * kw + larguraU(&g_neg, "Shift", 17 * s) + larguraU(&g_neg, "F1", 17 * s) + larguraU(&g_neg, "Esc", 17 * s)
        + larguraU(&g_reg, " + ", 18 * s) + larguraU(&g_reg, "  ou  ", 18 * s) + larguraU(&g_reg, "  fecha o menu", 18 * s) + kw;
    int comEsc = tx + larguraDicas <= limite;
    tx = tecla("Shift", tx, ty, s); tx = escreveU(&g_reg, " + ", tx, ty + 4 * s, 18 * s, COR_TITULO);
    tx = tecla("F1", tx, ty, s);
    if (comEsc) { tx = escreveU(&g_reg, "  ou  ", tx, ty + 4 * s, 18 * s, COR_TITULO); tx = tecla("Esc", tx, ty, s); }
    escreveU(&g_reg, "  fecha o menu", tx, ty + 4 * s, 18 * s, COR_TITULO);
    if (g_idJogo) {
        escreveU(&g_reg, "Abrir este jogo sempre assim", txtX, H - bb + 28 * s, 20 * s, COR_BRANCO);
        chave(A_LEMBRAR, g_ov->lembrar != 0, chX, H - bb + 27 * s, s);
    }
    pilula(A_FECHAR, IC_VOLTAR, "Voltar ao jogo", pilX, H - bb + 16 * s, W - m, H - 16 * s, 0, s);
}

// cursor do menu (o do Windows fica escondido: em tela cheia exclusiva ele nem sempre aparece)
static void montaCursor(void) {
    if (!g_ov->mouseVisivel) return;
    float e = g_H / 1080.0f * 0.85f; if (e < 0.5f) e = 0.5f;
    float x = g_ov->mx - 3 * e, y = g_ov->my - 3 * e;
    quadG(&g_seta[0], x, y, x + CURSOR_W * e, y + CURSOR_H * e, COR_PRETO);
    quadG(&g_seta[1], x, y, x + CURSOR_W * e, y + CURSOR_H * e, COR_BRANCO);
}

// monta em g_v (coordenadas -1..1) tudo o que o overlay mostra para uma tela W x H (igual em todas as APIs)
static void montaOverlay(float W, float H) {
    g_nv = 0;
    g_W = W; g_H = H;
    g_ov->W = W; g_ov->H = H;
    g_barraCima = g_barraBaixo = 0;
    if (g_menuAberto) montaMenu();
    if (g_fpsVisivel) montaContador();
    if (g_menuAberto) montaCursor();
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
