// Niw Input — com o menu do overlay aberto, o jogo não recebe teclado, mouse nem controle (como na Steam).
// Por todos os caminhos que os jogos usam para ler a entrada:
//   - mensagens da janela (PeekMessage/GetMessage e a própria janela, em texto.c);
//   - leitura direta do teclado (GetAsyncKeyState, GetKeyState, GetKeyboardState);
//   - entrada crua (GetRawInputData, GetRawInputBuffer): mouse parado e teclas viram "soltas";
//   - cursor (GetCursorPos parado, SetCursorPos e ClipCursor guardados para quando o menu fechar, SetCursor);
//   - XInput (controle zerado) e DirectInput (teclado/mouse zerados, joystick parado e sem botões).
// Soltar tecla ou botão sempre passa: o jogo não fica com tecla presa ao fechar o menu.
// As trocas são nas importações dos módulos do jogo e no GetProcAddress; no DirectInput, na vtable dos
// dispositivos. Incluído por overlay.c (só na niwinput.dll).
#define DIRECTINPUT_VERSION 0x0800
#include <dinput.h>

static DWORD estado(DWORD user, NIW_STATE *s, int ex);
static DWORD WINAPI padDoMenu(DWORD u, PadMenu *s) { return estado(u, (NIW_STATE *)s, 0); }

typedef SHORT(WINAPI *PGetKey)(int);
typedef BOOL(WINAPI *PGetKeyboardState)(PBYTE);
typedef BOOL(WINAPI *PGetCursorPos)(LPPOINT);
typedef BOOL(WINAPI *PSetCursorPos)(int, int);
typedef BOOL(WINAPI *PClipCursor)(const RECT *);
typedef HCURSOR(WINAPI *PSetCursor)(HCURSOR);
typedef UINT(WINAPI *PGetRawInputBuffer)(PRAWINPUT, PUINT, UINT);
typedef BOOL(WINAPI *PPeekMessage)(LPMSG, HWND, UINT, UINT, UINT);
typedef BOOL(WINAPI *PGetMessage)(LPMSG, HWND, UINT, UINT);
typedef DWORD(WINAPI *PXGet)(DWORD, NIW_STATE *);
typedef DWORD(WINAPI *PXKey)(DWORD, DWORD, NIW_KEYSTROKE *);

static PGetKey o_GetAsyncKeyState, o_GetKeyState;
static PGetKeyboardState o_GetKeyboardState;
static PGetCursorPos o_GetCursorPos, o_GetPhysicalCursorPos;
static PSetCursorPos o_SetCursorPos;
static PClipCursor o_ClipCursor;
static PSetCursor o_SetCursor;
static PGetRawInputBuffer o_GetRawInputBuffer;
static PPeekMessage o_PeekMessageA, o_PeekMessageW;
static PGetMessage o_GetMessageA, o_GetMessageW;
static PXGet o_XGetOv, o_XGetExOv;
static PXKey o_XKeyOv;
static int g_entradaLigada;

// ---------------------------------------------------------------- teclado, mensagens e cursor
static SHORT WINAPI n_GetAsyncKeyState(int vk) { return g_menuAberto ? 0 : o_GetAsyncKeyState(vk); }
static SHORT WINAPI n_GetKeyState(int vk) { SHORT r = o_GetKeyState(vk); return g_menuAberto ? (SHORT)(r & 1) : r; } // fica só o Caps/Num Lock
static BOOL WINAPI n_GetKeyboardState(PBYTE b) {
    BOOL r = o_GetKeyboardState(b);
    if (r && b && g_menuAberto) for (int i = 0; i < 256; i++) b[i] &= 1;
    return r;
}

static void filtraMsg(MSG *m) {
    if (g_menuAberto && entradaBloqueada(m->message) && !(m->message == WM_SYSKEYDOWN && m->wParam == VK_F4)) m->message = WM_NULL;
}
static BOOL WINAPI n_PeekMessageA(LPMSG m, HWND w, UINT a, UINT b, UINT r) { BOOL ok = o_PeekMessageA(m, w, a, b, r); if (ok && m) filtraMsg(m); return ok; }
static BOOL WINAPI n_PeekMessageW(LPMSG m, HWND w, UINT a, UINT b, UINT r) { BOOL ok = o_PeekMessageW(m, w, a, b, r); if (ok && m) filtraMsg(m); return ok; }
static BOOL WINAPI n_GetMessageA(LPMSG m, HWND w, UINT a, UINT b) { BOOL ok = o_GetMessageA(m, w, a, b); if (ok > 0 && m) filtraMsg(m); return ok; }
static BOOL WINAPI n_GetMessageW(LPMSG m, HWND w, UINT a, UINT b) { BOOL ok = o_GetMessageW(m, w, a, b); if (ok > 0 && m) filtraMsg(m); return ok; }

// o jogo vê o cursor parado onde estava; o que ele pedir de posição/área presa vale quando o menu fechar
static BOOL WINAPI n_GetCursorPos(LPPOINT p) { if (g_menuAberto && p) { *p = g_ov->posAntes; return TRUE; } return o_GetCursorPos(p); }
static BOOL WINAPI n_GetPhysicalCursorPos(LPPOINT p) { if (g_menuAberto && p) { *p = g_ov->posAntes; return TRUE; } return o_GetPhysicalCursorPos(p); }
static BOOL WINAPI n_SetCursorPos(int x, int y) { if (g_menuAberto) { g_ov->posAntes.x = x; g_ov->posAntes.y = y; return TRUE; } return o_SetCursorPos(x, y); }
static BOOL WINAPI n_ClipCursor(const RECT *r) {
    if (!g_menuAberto) return o_ClipCursor(r);
    if (r && clipDeVerdade(r)) { g_ov->clipJogo = *r; g_ov->temClip = 1; } else g_ov->temClip = 0;
    return TRUE;
}
static HCURSOR WINAPI n_SetCursor(HCURSOR c) {
    if (!g_menuAberto) return o_SetCursor(c);
    HCURSOR antes = g_ov->cursorJogo; g_ov->cursorJogo = c; g_ov->cursorTrocado = 1;
    return antes;
}

// ---------------------------------------------------------------- entrada crua
static void neutralizaRaw(BYTE *p, UINT cab) {
    DWORD tipo = ((RAWINPUTHEADER *)p)->dwType;
    if (tipo == RIM_TYPEMOUSE) {
        RAWMOUSE *m = (RAWMOUSE *)(p + cab);
        m->usFlags = MOUSE_MOVE_RELATIVE; m->lLastX = m->lLastY = 0; m->ulRawButtons = 0;
        m->usButtonFlags &= RI_MOUSE_LEFT_BUTTON_UP | RI_MOUSE_RIGHT_BUTTON_UP | RI_MOUSE_MIDDLE_BUTTON_UP | RI_MOUSE_BUTTON_4_UP | RI_MOUSE_BUTTON_5_UP;
        m->usButtonData = 0;
    } else if (tipo == RIM_TYPEKEYBOARD) {
        RAWKEYBOARD *k = (RAWKEYBOARD *)(p + cab);
        if (!(k->Flags & RI_KEY_BREAK)) { k->Flags |= RI_KEY_BREAK; k->Message = k->Message == WM_SYSKEYDOWN ? WM_SYSKEYUP : WM_KEYUP; }
    }
}

// chamada pelo GetRawInputData trocado (ganchos.c)
static void rawLido(UINT cmd, LPVOID d, UINT r) {
    if (!g_rawVisto) InterlockedExchange(&g_rawVisto, 1);
    if (g_menuAberto && cmd == RID_INPUT && d && r != (UINT)-1 && r >= sizeof(RAWINPUTHEADER)) neutralizaRaw((BYTE *)d, sizeof(RAWINPUTHEADER));
}

static UINT WINAPI n_GetRawInputBuffer(PRAWINPUT d, PUINT tam, UINT cab) {
    UINT r = o_GetRawInputBuffer(d, tam, cab);
    if (!g_rawVisto) InterlockedExchange(&g_rawVisto, 1);
    if (!d || !r || r == (UINT)-1 || !g_menuAberto) return r;
    // jogo de 32 bits num Windows de 64: aqui os cabeçalhos vêm no formato de 64 bits (24 bytes, alinhados em 8)
    BOOL wow = FALSE;
    if (sizeof(void *) == 4) IsWow64Process(GetCurrentProcess(), &wow);
    UINT hc = wow ? 24 : sizeof(RAWINPUTHEADER), alinha = (wow || sizeof(void *) == 8) ? 8 : 4;
    BYTE *p = (BYTE *)d, *fim = (BYTE *)d + (tam ? *tam : 0); // com buffer, *tam é o tamanho dele
    for (UINT i = 0; i < r && p < fim; i++) {
        DWORD t = ((RAWINPUTHEADER *)p)->dwSize;
        if (t < hc) break;
        neutralizaRaw(p, hc);
        p = (BYTE *)(((ULONG_PTR)p + t + alinha - 1) & ~(ULONG_PTR)(alinha - 1));
    }
    return r;
}

// ---------------------------------------------------------------- XInput (só com o controle fora do Niw Input;
// com ele ligado, as funções exportadas pela própria DLL fazem isso)
static DWORD padBloqueado(DWORD r, NIW_STATE *s) {
    if (r == ERROR_SUCCESS && s && g_menuAberto) { memset(&s->Gamepad, 0, sizeof s->Gamepad); s->dwPacketNumber += 0x40000000; }
    return r;
}
static DWORD WINAPI n_XGetOv(DWORD u, NIW_STATE *s) { return padBloqueado(o_XGetOv ? o_XGetOv(u, s) : ERROR_DEVICE_NOT_CONNECTED, s); }
static DWORD WINAPI n_XGetExOv(DWORD u, NIW_STATE *s) { return padBloqueado(o_XGetExOv ? o_XGetExOv(u, s) : ERROR_DEVICE_NOT_CONNECTED, s); }
static DWORD WINAPI n_XKeyOv(DWORD u, DWORD r, NIW_KEYSTROKE *k) { return g_menuAberto ? ERROR_EMPTY : o_XKeyOv ? o_XKeyOv(u, r, k) : ERROR_DEVICE_NOT_CONNECTED; }

// ---------------------------------------------------------------- DirectInput (vtable dos dispositivos)
typedef HRESULT(STDMETHODCALLTYPE *PDiEstado)(void *, DWORD, void *);
typedef HRESULT(STDMETHODCALLTYPE *PDiDados)(void *, DWORD, void *, DWORD *, DWORD);
typedef HRESULT(STDMETHODCALLTYPE *PDiCaps)(void *, DIDEVCAPS *);
typedef struct { void **vt; PDiEstado estado; PDiDados dados; PDiEstado estadoV; PDiDados dadosV; } VtDi; // ...V: as verdadeiras (ver verdadeiraNaVt)
static VtDi g_vtDi[8];
static volatile LONG g_nVtDi;
typedef struct { void *dev; int tipo; DWORD tam; BYTE ultimo[512]; } DevDi; // tipo: 1 teclado, 2 mouse, 3 joystick/outro
static DevDi g_devDi[16];

static VtDi *vtDi(void *dev) {
    void **vt = *(void ***)dev;
    for (LONG i = 0; i < g_nVtDi; i++) if (g_vtDi[i].vt == vt) return &g_vtDi[i];
    return NULL;
}

static DevDi *devDi(void *dev) {
    for (int i = 0; i < 16; i++) if (g_devDi[i].dev == dev) return &g_devDi[i];
    for (int i = 0; i < 16; i++) if (!g_devDi[i].dev) {
        DIDEVCAPS c; memset(&c, 0, sizeof c); c.dwSize = sizeof c;
        int tipo = 3;
        if (SUCCEEDED(((PDiCaps)(*(void ***)dev)[3])(dev, &c))) {
            BYTE t = GET_DIDEVICE_TYPE(c.dwDevType);
            if (t == DI8DEVTYPE_KEYBOARD || t == 3) tipo = 1;      // 3: teclado no DirectInput antigo
            else if (t == DI8DEVTYPE_MOUSE || t == 2) tipo = 2;    // 2: mouse no DirectInput antigo
        }
        g_devDi[i].tipo = tipo;
        if (InterlockedCompareExchangePointer(&g_devDi[i].dev, dev, NULL) == NULL) return &g_devDi[i];
    }
    return NULL;
}

static HRESULT STDMETHODCALLTYPE n_DiEstado(void *dev, DWORD tam, void *d) {
    VtDi *v = vtDi(dev);
    if (!v) return DIERR_NOTINITIALIZED;
    int prim = entraGancho(V_DIEST);
    PDiEstado f = prim ? v->estado : (PDiEstado)semDesvio((void *)v->estadoV);
    HRESULT r = f ? f(dev, tam, d) : DIERR_NOTINITIALIZED;
    if (!prim) return r; // voltou pelo gancho de outro programa: quem filtra é a chamada de fora
    saiGancho(V_DIEST);
    if (FAILED(r) || !d) return r;
    DevDi *x = devDi(dev);
    if (!x) return r;
    if (!g_menuAberto) { if (x->tipo == 3 && tam <= sizeof x->ultimo) { memcpy(x->ultimo, d, tam); x->tam = tam; } return r; }
    if (x->tipo != 3) memset(d, 0, tam);
    else if (x->tam == tam) {
        // joystick: eixos como estavam antes do menu (zero seria o analógico todo para um lado), sem botões
        memcpy(d, x->ultimo, tam);
        if (tam == sizeof(DIJOYSTATE) || tam == sizeof(DIJOYSTATE2)) {
            DIJOYSTATE *j = (DIJOYSTATE *)d;
            for (int k = 0; k < 4; k++) j->rgdwPOV[k] = 0xFFFFFFFF;
            memset((BYTE *)d + FIELD_OFFSET(DIJOYSTATE, rgbButtons), 0, tam == sizeof(DIJOYSTATE) ? 32 : 128);
        }
    }
    return r;
}

static HRESULT STDMETHODCALLTYPE n_DiDados(void *dev, DWORD tamObj, void *d, DWORD *n, DWORD fl) {
    VtDi *v = vtDi(dev);
    if (!v) return DIERR_NOTINITIALIZED;
    int prim = entraGancho(V_DIDADOS);
    PDiDados f = prim ? v->dados : (PDiDados)semDesvio((void *)v->dadosV);
    HRESULT r = f ? f(dev, tamObj, d, n, fl) : DIERR_NOTINITIALIZED;
    if (!prim) return r; // voltou pelo gancho de outro programa: quem filtra é a chamada de fora
    saiGancho(V_DIDADOS);
    if (FAILED(r) || !g_menuAberto || !d || !n || (fl & DIGDD_PEEK) || tamObj < 8) return r;
    DevDi *x = devDi(dev);
    int tipo = x ? x->tipo : 3;
    BYTE *p = (BYTE *)d; DWORD k = 0;
    for (DWORD i = 0; i < *n; i++) {
        DWORD ofs = *(DWORD *)(p + i * tamObj), dado = *(DWORD *)(p + i * tamObj + 4);
        int solta = !(dado & 0x80);
        // só passam as teclas/botões soltos
        int fica = tipo == 1 ? solta : tipo == 2 ? (solta && ofs >= DIMOFS_BUTTON0 && ofs <= DIMOFS_BUTTON7)
                 : (solta && ofs >= FIELD_OFFSET(DIJOYSTATE2, rgbButtons) && ofs < FIELD_OFFSET(DIJOYSTATE2, rgbButtons) + 128);
        if (fica) { if (k != i) memmove(p + k * tamObj, p + i * tamObj, tamObj); k++; }
    }
    *n = k;
    return r;
}

static void instalaVtDi(void *dev) {
    void **vt = *(void ***)dev;
    if (vtDi(dev) || g_nVtDi >= (LONG)(sizeof g_vtDi / sizeof g_vtDi[0])) return;
    VtDi *v = &g_vtDi[g_nVtDi];
    v->vt = vt; v->estado = (PDiEstado)vt[9]; v->dados = (PDiDados)vt[10];
    v->estadoV = (PDiEstado)verdadeiraNaVt(vt, 9); v->dadosV = (PDiDados)verdadeiraNaVt(vt, 10);
    InterlockedIncrement(&g_nVtDi);
    trocaNaVt(vt, 9, (void *)n_DiEstado);
    trocaNaVt(vt, 10, (void *)n_DiDados);
}

// cria um teclado e um mouse do DirectInput só para achar a vtable dos dispositivos (a mesma dos do jogo)
typedef HRESULT(STDMETHODCALLTYPE *PCriaDev)(void *, REFGUID, void **, void *);
typedef ULONG(STDMETHODCALLTYPE *PSolta)(void *);
static void dispositivosDi(void *di) {
    const GUID *gs[2] = { &GUID_SysKeyboard, &GUID_SysMouse };
    for (int g = 0; g < 2; g++) {
        void *dev = NULL;
        if (SUCCEEDED(((PCriaDev)(*(void ***)di)[3])(di, gs[g], &dev, NULL)) && dev) { instalaVtDi(dev); ((PSolta)(*(void ***)dev)[2])(dev); }
    }
    ((PSolta)(*(void ***)di)[2])(di);
}

static void procuraDInput(void) {
    static volatile LONG feito8, feito7;
    HMODULE m8 = GetModuleHandleW(L"dinput8.dll");
    if (m8 && !InterlockedExchange(&feito8, 1)) {
        typedef HRESULT(WINAPI *PCria8)(HINSTANCE, DWORD, REFIID, LPVOID *, LPUNKNOWN);
        PCria8 cria = (PCria8)GetProcAddress(m8, "DirectInput8Create");
        const IID *iids[2] = { &IID_IDirectInput8W, &IID_IDirectInput8A };
        for (int k = 0; cria && k < 2; k++) { void *di = NULL; if (SUCCEEDED(cria(g_eu, DIRECTINPUT_VERSION, iids[k], &di, NULL)) && di) dispositivosDi(di); }
        logf_("overlay: DirectInput 8 do jogo preparado para o menu (%ld tabelas)", g_nVtDi);
    }
    HMODULE m7 = GetModuleHandleW(L"dinput.dll");
    if (m7 && !InterlockedExchange(&feito7, 1)) {
        typedef HRESULT(WINAPI *PCria7)(HINSTANCE, DWORD, void **, LPUNKNOWN);
        const char *nomes[2] = { "DirectInputCreateW", "DirectInputCreateA" };
        for (int k = 0; k < 2; k++) {
            PCria7 cria = (PCria7)GetProcAddress(m7, nomes[k]);
            void *di = NULL;
            if (cria && SUCCEEDED(cria(g_eu, 0x0700, &di, NULL)) && di) dispositivosDi(di);
        }
        logf_("overlay: DirectInput antigo do jogo preparado para o menu (%ld tabelas)", g_nVtDi);
    }
}

// ---------------------------------------------------------------- ligar
typedef struct { const char *nome; void *novo; void **orig; int xinput; } TrocaEntrada; // xinput: número da função na XInput
static const TrocaEntrada g_te[] = {
    { "GetAsyncKeyState", (void *)n_GetAsyncKeyState, (void **)&o_GetAsyncKeyState, 0 },
    { "GetKeyState", (void *)n_GetKeyState, (void **)&o_GetKeyState, 0 },
    { "GetKeyboardState", (void *)n_GetKeyboardState, (void **)&o_GetKeyboardState, 0 },
    { "GetCursorPos", (void *)n_GetCursorPos, (void **)&o_GetCursorPos, 0 },
    { "GetPhysicalCursorPos", (void *)n_GetPhysicalCursorPos, (void **)&o_GetPhysicalCursorPos, 0 },
    { "SetCursorPos", (void *)n_SetCursorPos, (void **)&o_SetCursorPos, 0 },
    { "ClipCursor", (void *)n_ClipCursor, (void **)&o_ClipCursor, 0 },
    { "SetCursor", (void *)n_SetCursor, (void **)&o_SetCursor, 0 },
    { "GetRawInputBuffer", (void *)n_GetRawInputBuffer, (void **)&o_GetRawInputBuffer, 0 },
    { "PeekMessageA", (void *)n_PeekMessageA, (void **)&o_PeekMessageA, 0 },
    { "PeekMessageW", (void *)n_PeekMessageW, (void **)&o_PeekMessageW, 0 },
    { "GetMessageA", (void *)n_GetMessageA, (void **)&o_GetMessageA, 0 },
    { "GetMessageW", (void *)n_GetMessageW, (void **)&o_GetMessageW, 0 },
    { "GetRawInputData", (void *)n_GetRawInputData, (void **)&o_GetRawInputData, 0 },
    { "XInputGetState", (void *)n_XGetOv, (void **)&o_XGetOv, 2 },
    { "XInputGetKeystroke", (void *)n_XKeyOv, (void **)&o_XKeyOv, 8 },
    { NULL, (void *)n_XGetExOv, (void **)&o_XGetExOv, 100 }, // XInputGetStateEx (só pelo número)
};
#define N_TE ((int)(sizeof g_te / sizeof g_te[0]))

static int moduloXInput(HMODULE m) { WCHAR p[MAX_PATH]; return m && GetModuleFileNameW(m, p, MAX_PATH) && ehXInputW(p); }

// GetProcAddress do jogo (com o controle ligado, chamado pelo n_GetProcAddress de ganchos.c)
static FARPROC entradaPorNome(HMODULE m, LPCSTR n, FARPROC r) {
    if (!r || !n || !g_entradaLigada) return r;
    if (IS_INTRESOURCE(n)) {
        if (opt_controle || !moduloXInput(m)) return r;
        for (int i = 0; i < N_TE; i++) if (g_te[i].xinput == (int)(ULONG_PTR)n) { if (!*g_te[i].orig) *g_te[i].orig = (void *)r; return (FARPROC)g_te[i].novo; }
        return r;
    }
    for (int i = 0; i < N_TE; i++) if (g_te[i].nome && !strcmp(n, g_te[i].nome)) {
        if (g_te[i].xinput && (opt_controle || !moduloXInput(m))) return r;
        if (!*g_te[i].orig) *g_te[i].orig = (void *)r;
        return (FARPROC)g_te[i].novo;
    }
    return r;
}
static FARPROC WINAPI n_GetProcAddressOv(HMODULE m, LPCSTR n) { return entradaPorNome(m, n, o_GetProcAddress(m, n)); }

static void menuMudou(int aberto) {
    if (!aberto) return;
    procuraDInput();
    trocaEmTodos(); // módulos que o jogo carregou por caminhos que a DLL não viu
}

static void ligaEntrada(void) {
    HMODULE u = GetModuleHandleW(L"user32.dll");
    if (!u) u = LoadLibraryW(L"user32.dll");
    for (int i = 0; i < N_TE; i++) if (!g_te[i].xinput && !*g_te[i].orig) *g_te[i].orig = (void *)GetProcAddress(u, g_te[i].nome);
    if (opt_controle) g_lePad = padDoMenu; // vê também os controles PlayStation do Niw Input
    EnterCriticalSection(&g_csGanchos);
    for (int i = 0; i < N_TE; i++) {
        if (g_te[i].xinput && opt_controle) continue; // com o controle ligado a XInput do jogo já é a do Niw Input
        int ja = 0;
        for (int k = 0; k < g_nTrocas; k++) if (g_te[i].nome && g_trocas[k].nome && !strcmp(g_trocas[k].nome, g_te[i].nome)) ja = 1;
        if (ja || g_nTrocas + 2 > (int)(sizeof g_trocas / sizeof g_trocas[0])) continue;
        Troca t = { g_te[i].nome, 0, g_te[i].novo, g_te[i].orig };
        if (g_te[i].nome) g_trocas[g_nTrocas++] = t;
        // XInput importada pelo número
        if (g_te[i].xinput) { Troca o = { NULL, (WORD)g_te[i].xinput, g_te[i].novo, g_te[i].orig }; g_trocas[g_nTrocas++] = o; }
    }
    if (!opt_controle && g_nTrocas + 5 <= (int)(sizeof g_trocas / sizeof g_trocas[0])) {
        // só o overlay: GetProcAddress e LoadLibrary (módulos que o jogo carrega depois)
        Troca gp = { "GetProcAddress", 0, (void *)n_GetProcAddressOv, NULL };
        Troca la = { "LoadLibraryA", 0, (void *)n_LoadLibraryA, NULL }, lw = { "LoadLibraryW", 0, (void *)n_LoadLibraryW, NULL };
        Troca lea = { "LoadLibraryExA", 0, (void *)n_LoadLibraryExA, NULL }, lew = { "LoadLibraryExW", 0, (void *)n_LoadLibraryExW, NULL };
        g_trocas[g_nTrocas++] = gp;
        g_trocas[g_nTrocas++] = la; g_trocas[g_nTrocas++] = lw; g_trocas[g_nTrocas++] = lea; g_trocas[g_nTrocas++] = lew;
    }
    g_entradaLigada = 1;
    LeaveCriticalSection(&g_csGanchos);
    trocaEmTodos();
}
