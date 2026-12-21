// Niw Input — upscale com IA ligado pelo menu do overlay (Shift+F1). Ao ligar:
//   1. tira o jogo da tela cheia exclusiva (DXGI) e não deixa ele voltar enquanto o upscale estiver ligado;
//   2. diminui a janela do jogo para a resolução escolhida (1,5x ou 2x menor que o monitor) e centraliza;
//   3. pede ao launcher para abrir o Niw Escala (captura + IA da NVIDIA), que mostra a imagem aumentada por cima;
//   4. confere depois de alguns segundos se o jogo aceitou; se não, mostra no menu o que fazer nas opções do jogo.
// Ao desligar, devolve a janela (e a tela cheia) como estavam. Incluído por overlay.c.

static IDXGISwapChain *volatile g_scJogo; // última troca de quadros vista no Present
static volatile LONG g_escPedido;         // 1 = sair da tela cheia no próximo quadro; 2 = voltar para ela
static struct { HWND w; RECT r; int telaCheia, salvo; } g_escAntes;
static volatile LONG g_escGeracao;        // cada liga/desliga invalida a conferência que estava em andamento

static void escalaMsg(int aviso, const char *fmt, ...) {
    char u[480]; va_list a; va_start(a, fmt); vsnprintf(u, sizeof u, fmt, a); va_end(a);
    cp1252(u, g_ov->escalaMsg, sizeof g_ov->escalaMsg); g_ov->escalaMsgCor = aviso;
    logf_("upscale: %s", u);
}

// na thread do Present do jogo: sair/voltar da tela cheia exclusiva
static void escalaNoQuadro(IDXGISwapChain *sc) {
    g_scJogo = sc;
    LONG p = g_escPedido;
    if (!p) return;
    InterlockedExchange(&g_escPedido, 0);
    BOOL fs = FALSE; IDXGIOutput *o = NULL;
    if (FAILED(IDXGISwapChain_GetFullscreenState(sc, &fs, &o))) return;
    SOLTA(o);
    TabelaVt *t = tabelaDe(sc);
    if (!t->sfs) return;
    if (p == 1 && fs) { g_escAntes.telaCheia = 1; t->sfs(sc, FALSE, NULL); logf_("upscale: o jogo saiu da tela cheia exclusiva"); }
    else if (p == 2 && !fs && g_escAntes.telaCheia) { g_escAntes.telaCheia = 0; t->sfs(sc, TRUE, NULL); logf_("upscale: o jogo voltou para a tela cheia exclusiva"); }
}

// o jogo não volta para a tela cheia exclusiva enquanto o upscale estiver ligado (a captura não pega tela cheia exclusiva)
static HRESULT STDMETHODCALLTYPE n_SetFullscreenState(IDXGISwapChain *sc, BOOL fs, IDXGIOutput *o) {
    TabelaVt *t = tabelaDe(sc);
    if (!entraGancho(V_SFS)) { PSetFS v = (PSetFS)semDesvio((void *)t->sfsV); return v ? v(sc, fs, o) : DXGI_ERROR_NOT_CURRENTLY_AVAILABLE; } // voltou pelo gancho de outro programa
    HRESULT r;
    if (fs && g_ov->escala) { logf_("upscale: o jogo tentou voltar para a tela cheia (mantido em janela)"); r = DXGI_ERROR_NOT_CURRENTLY_AVAILABLE; }
    else r = t->sfs(sc, fs, o);
    saiGancho(V_SFS);
    return r;
}

static void escalaDevolveJanela(void) {
    if (g_escAntes.salvo && IsWindow(g_escAntes.w)) {
        RECT r = g_escAntes.r;
        SetWindowPos(g_escAntes.w, NULL, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    }
    g_escAntes.salvo = 0;
    if (g_escAntes.telaCheia) InterlockedExchange(&g_escPedido, 2);
}

static void escalaParaNoLauncher(void) {
    char ped[64], resp[120];
    sprintf_s(ped, sizeof ped, "escala desliga %lu\n", GetCurrentProcessId());
    falaLauncher(ped, resp, sizeof resp);
}

// tamanho da imagem que o jogo desenha agora (DXGI), 0 se não souber
static int larguraDesenho(void) {
    int w = 0;
    __try { IDXGISwapChain *sc = g_scJogo; DXGI_SWAP_CHAIN_DESC d; if (sc && SUCCEEDED(IDXGISwapChain_GetDesc(sc, &d))) w = d.BufferDesc.Width; }
    __except (EXCEPTION_EXECUTE_HANDLER) { w = 0; }
    return w;
}

static DWORD WINAPI escalaAplica(LPVOID p) {
    LONG ger = (LONG)((INT_PTR)p >> 1);
    int automatico = (int)((INT_PTR)p & 1); // 1 = veio do "Abrir sempre assim": se falhar, o desejo guardado fica como está
    HWND w = g_escAntes.w;
    Sleep(400); // o jogo sai da tela cheia no próximo quadro
    if (ger != g_escGeracao || !IsWindow(w)) return 0;
    MONITORINFO mi = { sizeof mi }; GetMonitorInfoW(MonitorFromWindow(w, MONITOR_DEFAULTTONEAREST), &mi);
    int mw = mi.rcMonitor.right - mi.rcMonitor.left, mh = mi.rcMonitor.bottom - mi.rcMonitor.top;
    float f = g_ov->escalaFator ? 2.0f : 1.5f;
    int tw = ((int)(mw / f)) & ~1, th = ((int)(mh / f)) & ~1;
    // janela menor, no meio do monitor (fica escondida atrás da imagem aumentada)
    if (IsZoomed(w)) { ShowWindowAsync(w, SW_RESTORE); Sleep(200); }
    RECT r = { 0, 0, tw, th };
    AdjustWindowRectEx(&r, (DWORD)GetWindowLongW(w, GWL_STYLE), FALSE, (DWORD)GetWindowLongW(w, GWL_EXSTYLE));
    int ww = r.right - r.left, wh = r.bottom - r.top;
    SetWindowPos(w, NULL, mi.rcMonitor.left + (mw - ww) / 2, mi.rcMonitor.top + (mh - wh) / 2, ww, wh, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    escalaMsg(0, "Preparando o upscale (%dx%d)...", tw, th);
    // o launcher abre o Niw Escala (pode mostrar antes a janela que pede para ligar a IA da NVIDIA)
    char ped[80], resp[400];
    int quadros = g_ov->escalaQuadros != 0;
    sprintf_s(ped, sizeof ped, "escala liga %d %lu %d\n", g_idJogo, GetCurrentProcessId(), quadros);
    int rr = falaLauncher(ped, resp, sizeof resp);
    if (ger != g_escGeracao) return 0;
    if (rr <= 0 || strncmp(resp, "ok", 2)) {
        if (rr < 0) escalaMsg(1, "O launcher precisa estar aberto para o upscale.");
        else escalaMsg(1, "%s", rr ? resp : "O launcher não respondeu.");
        InterlockedExchange(&g_ov->escala, 0); g_ov->escalaQuadros = 0; escalaDevolveJanela();
        if (!automatico && g_ov->lembrar) guardaEscolhas(0); // o usuário ligou e não deu certo: não deixa "ligado" gravado
        return 0;
    }
    const char *modo = strstr(resp, " ia") ? "IA da NVIDIA" : strstr(resp, " intel") ? "super-resolução da Intel" : "rede neural do launcher";
    Sleep(2500); // o jogo leva um tempo para se ajustar à janela nova
    if (ger != g_escGeracao) return 0;
    RECT c; GetClientRect(w, &c);
    if (abs(c.right - tw) > tw / 10 || abs(c.bottom - th) > th / 10) {
        // o jogo voltou ao tamanho antigo (tela cheia própria, janela travada): o usuário precisa mudar nas opções do jogo
        // "janela sem borda" não serve: o jogo estica a janela de volta para a tela inteira (visto no Hollow Knight)
        escalaMsg(1, "Este jogo não deixou mudar a janela sozinho. Nas opções de vídeo do jogo escolha Modo janela (Janela sem borda NÃO funciona) e a resolução %dx%d, depois ligue de novo.", tw, th);
        InterlockedExchange(&g_ov->escala, 0); g_ov->escalaQuadros = 0; escalaParaNoLauncher(); escalaDevolveJanela();
        if (!automatico && g_ov->lembrar) guardaEscolhas(0);
        return 0;
    }
    int bw = larguraDesenho();
    if (bw > tw + tw / 10)
        escalaMsg(1, "Ligado (%s%s), mas o jogo ainda desenha em %d de largura. Para ganhar desempenho, escolha %dx%d nas opções de vídeo do jogo.", modo, quadros ? " com geração de quadros" : "", bw, tw, th);
    else
        escalaMsg(0, "Ligado: o jogo roda em %dx%d e aparece em %dx%d pela %s%s.", (int)c.right, (int)c.bottom, mw, mh, modo, quadros ? " com geração de quadros" : "");
    return 0;
}

static DWORD WINAPI escalaDesligaThread(LPVOID p) {
    (void)p;
    escalaParaNoLauncher();
    escalaDevolveJanela();
    escalaMsg(0, "Upscale desligado.");
    return 0;
}

static void escalaLigaEx(int liga, int automatico) {
    LONG ger = InterlockedIncrement(&g_escGeracao);
    HWND w = g_ov->janela ? g_ov->janela : janelaDoJogo();
    if (!w) { escalaMsg(1, "Não achei a janela do jogo."); return; }
    HANDLE t;
    if (liga) {
        if (!g_escAntes.salvo) { GetWindowRect(w, &g_escAntes.r); g_escAntes.salvo = 1; g_escAntes.telaCheia = 0; }
        g_escAntes.w = w;
        InterlockedExchange(&g_ov->escala, 1);
        InterlockedExchange(&g_escPedido, 1);
        t = CreateThread(NULL, 0, escalaAplica, (LPVOID)(INT_PTR)(((INT_PTR)ger << 1) | (automatico ? 1 : 0)), 0, NULL);
    } else {
        InterlockedExchange(&g_ov->escala, 0); g_ov->escalaQuadros = 0; // a chave de gerar quadros volta para desligada
        t = CreateThread(NULL, 0, escalaDesligaThread, NULL, 0, NULL);
    }
    if (t) CloseHandle(t);
}
static void escalaLiga(int liga) { escalaLigaEx(liga, 0); }

// "Abrir este jogo sempre assim": o launcher abre o jogo com NIWINPUT_ESCALA (1 = upscale, 2 = upscale com geração de quadros).
// Espera o jogo desenhar (primeiro quadro e uns 8 s de quadros seguidos, para passar de telas de carregamento e logos) e liga
// sozinho, no máximo até 3 minutos depois de a DLL entrar. Se o usuário já ligou antes (pelo menu), não faz nada.
static DWORD WINAPI escalaAutoThread(LPVOID p) {
    (void)p;
    ULONGLONG inicio = GetTickCount64(), seguido = 0;
    volatile int *total = &g_quadrosTotal;
    int ultimo = *total;
    LONG gerIni = g_escGeracao; // se o usuário ligar/desligar o upscale pelo menu, a geração muda e esta thread desiste
    while (GetTickCount64() - inicio < 180000) {
        Sleep(500);
        if (gerIni != g_escGeracao) { logf_("upscale: ligar sozinho cancelado, o usuário mexeu"); return 0; }
        int agora = *total;
        if (agora > 0 && agora > ultimo) seguido += 500; else seguido = 0; // parou de desenhar (carregando): recomeça a contar
        ultimo = agora;
        if (seguido >= 8000) {
            // confere de novo logo antes de mexer em qualquer coisa
            if (gerIni != g_escGeracao) { logf_("upscale: ligar sozinho cancelado, o usuário mexeu"); return 0; }
            if (!g_ov->escala) {
                g_ov->escalaQuadros = g_escalaAuto == 2;
                logf_("upscale: ligado sozinho (Abrir sempre assim)");
                escalaLigaEx(1, 1);
            }
            return 0;
        }
    }
    logf_("upscale: o jogo não desenhou a tempo; não liguei sozinho");
    return 0;
}

static void escalaAutoInicia(void) {
    if (g_escalaAuto <= 0) return;
    HANDLE t = CreateThread(NULL, 0, escalaAutoThread, NULL, 0, NULL);
    if (t) CloseHandle(t);
}
