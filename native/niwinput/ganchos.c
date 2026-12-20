// Niw Input — modo injetado (como o Steam Input faz): a DLL entra no processo do jogo ao abrir e
// troca, só nos módulos do próprio jogo (nunca nos do Windows), algumas funções:
//   - LoadLibrary*: pedidos da XInput recebem o Niw Input;
//   - GetProcAddress / RoGetActivationFactory: a Windows.Gaming.Input fica "indisponível", e as engines
//     (Unity, SDL, Unreal…) caem na XInput;
//   - CreateFile e Raw Input: o controle PlayStation original fica escondido do jogo (sem controle duplicado);
//   - CreateProcess: processos filhos (launcher do jogo, exe do Unreal) recebem o Niw Input também.
// Incluído por niwinput.c.

typedef HMODULE(WINAPI *PLoadLibraryA)(LPCSTR);
typedef HMODULE(WINAPI *PLoadLibraryW)(LPCWSTR);
typedef HMODULE(WINAPI *PLoadLibraryExA)(LPCSTR, HANDLE, DWORD);
typedef HMODULE(WINAPI *PLoadLibraryExW)(LPCWSTR, HANDLE, DWORD);
typedef FARPROC(WINAPI *PGetProcAddress)(HMODULE, LPCSTR);
typedef HANDLE(WINAPI *PCreateFileW)(LPCWSTR, DWORD, DWORD, LPSECURITY_ATTRIBUTES, DWORD, DWORD, HANDLE);
typedef HANDLE(WINAPI *PCreateFileA)(LPCSTR, DWORD, DWORD, LPSECURITY_ATTRIBUTES, DWORD, DWORD, HANDLE);
typedef BOOL(WINAPI *PCreateProcessW)(LPCWSTR, LPWSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCWSTR, LPSTARTUPINFOW, LPPROCESS_INFORMATION);
typedef BOOL(WINAPI *PCreateProcessA)(LPCSTR, LPSTR, LPSECURITY_ATTRIBUTES, LPSECURITY_ATTRIBUTES, BOOL, DWORD, LPVOID, LPCSTR, LPSTARTUPINFOA, LPPROCESS_INFORMATION);
typedef UINT(WINAPI *PGetRawInputDeviceList)(PRAWINPUTDEVICELIST, PUINT, UINT);
typedef UINT(WINAPI *PGetRawInputData)(HRAWINPUT, UINT, LPVOID, PUINT, UINT);
typedef HRESULT(WINAPI *PRoGetActivationFactory)(void *hstr, REFIID iid, void **f);
typedef PCWSTR(WINAPI *PWindowsGetStringRawBuffer)(void *hstr, UINT32 *len);

static PLoadLibraryA o_LoadLibraryA;
static PLoadLibraryW o_LoadLibraryW;
static PLoadLibraryExA o_LoadLibraryExA;
static PLoadLibraryExW o_LoadLibraryExW;
static PGetProcAddress o_GetProcAddress;
static PCreateFileW o_CreateFileW;
static PCreateFileA o_CreateFileA;
static PCreateProcessW o_CreateProcessW;
static PCreateProcessA o_CreateProcessA;
static PGetRawInputDeviceList o_GetRawInputDeviceList;
static PGetRawInputData o_GetRawInputData;
static PRoGetActivationFactory o_RoGetActivationFactory;
static PWindowsGetStringRawBuffer o_WindowsGetStringRawBuffer;

static HMODULE g_eu;            // o próprio Niw Input
static int g_injetado;          // 1 = modo injetado (ganchos ligados)
static int opt_esconderPs = 1;  // 1 = automático (esconde o original se o jogo usa a XInput); 2 = sempre; 0 = nunca
static int opt_semOverlay = 0;  // 1 = tira a camada da Steam (overlay/Steam Input) do jogo (desligado: os convites do online-fix usam o overlay)
static volatile LONG g_xinputUsado; // o jogo pediu a XInput (recebeu a do Niw Input)
static volatile LONG g_nativo;      // o jogo abriu o controle PlayStation sozinho antes: suporte nativo
static int opt_bloquearWgi = 1; // Windows.Gaming.Input indisponível
static volatile LONG g_wgiBloqueado, g_escondidos;
static int opt_controle = 1; // 0 = só o overlay (o Niw Input não mexe nos controles)
static int g_tarde; // a DLL entrou com o jogo já aberto (jogos da Steam): procura o que o jogo já criou
static int opt_depurar; // NIWINPUT_DEPURAR=1: registra cada DLL carregada e cada classe WinRT pedida
// entrada.c (menu do overlay segura a entrada do jogo)
static FARPROC entradaPorNome(HMODULE m, LPCSTR n, FARPROC r);
static void rawLido(UINT cmd, LPVOID d, UINT r);

static int ehXInput(const char *n) {
    const char *b = strrchr(n, '\\'); if (!b) b = strrchr(n, '/'); b = b ? b + 1 : n;
    return _strnicmp(b, "xinput1_", 8) == 0 || _strnicmp(b, "xinput9_1_0", 11) == 0;
}
static int ehXInputW(const WCHAR *n) {
    const WCHAR *b = wcsrchr(n, L'\\'); if (!b) b = wcsrchr(n, L'/'); b = b ? b + 1 : n;
    return _wcsnicmp(b, L"xinput1_", 8) == 0 || _wcsnicmp(b, L"xinput9_1_0", 11) == 0;
}
static int caminhoSony(const WCHAR *p) {
    if (!p) return 0;
    WCHAR baixo[600]; int i = 0;
    for (; p[i] && i < 599; i++) baixo[i] = (WCHAR)towlower(p[i]);
    baixo[i] = 0;
    if (!wcsstr(baixo, L"vid_054c")) return 0;
    return wcsstr(baixo, L"pid_0ce6") || wcsstr(baixo, L"pid_0df2") || wcsstr(baixo, L"pid_05c4") || wcsstr(baixo, L"pid_09cc") || wcsstr(baixo, L"pid_0ba0");
}

// ---------------------------------------------------------------- troca de funções importadas (IAT)
static int moduloDoSistema(HMODULE m) {
    WCHAR p[MAX_PATH], win[MAX_PATH];
    if (!GetModuleFileNameW(m, p, MAX_PATH)) return 1;
    GetWindowsDirectoryW(win, MAX_PATH);
    if (_wcsnicmp(p, win, lstrlenW(win)) == 0) return 1;
    const WCHAR *b = wcsrchr(p, L'\\'); b = b ? b + 1 : p;
    // camadas da Steam e do crack ficam como estão
    if (_wcsnicmp(b, L"gameoverlayrenderer", 19) == 0 || _wcsnicmp(b, L"OnlineFix", 9) == 0) return 1;
    if (_wcsicmp(b, L"niwvk.dll") == 0) return 1; // a camada Vulkan do overlay lê o teclado de verdade
    return m == g_eu;
}

typedef struct { const char *nome; WORD ordinal; void *novo; void **orig; } Troca;

static void trocaNoModulo(HMODULE m, const Troca *t, int qt) {
    BYTE *base = (BYTE *)m;
    IMAGE_DOS_HEADER *dos = (IMAGE_DOS_HEADER *)base;
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) return;
    IMAGE_NT_HEADERS *nt = (IMAGE_NT_HEADERS *)(base + dos->e_lfanew);
    IMAGE_DATA_DIRECTORY dir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
    if (!dir.VirtualAddress) return;
    for (IMAGE_IMPORT_DESCRIPTOR *d = (IMAGE_IMPORT_DESCRIPTOR *)(base + dir.VirtualAddress); d->Name; d++) {
        const char *dll = (const char *)(base + d->Name);
        int dllXInput = opt_controle && ehXInput(dll);
        IMAGE_THUNK_DATA *nomes = (IMAGE_THUNK_DATA *)(base + (d->OriginalFirstThunk ? d->OriginalFirstThunk : d->FirstThunk));
        IMAGE_THUNK_DATA *iat = (IMAGE_THUNK_DATA *)(base + d->FirstThunk);
        for (; nomes->u1.AddressOfData; nomes++, iat++) {
            const char *fn = NULL; WORD ord = 0;
            if (IMAGE_SNAP_BY_ORDINAL(nomes->u1.Ordinal)) ord = (WORD)IMAGE_ORDINAL(nomes->u1.Ordinal);
            else fn = (const char *)((IMAGE_IMPORT_BY_NAME *)(base + nomes->u1.AddressOfData))->Name;
            void *novo = NULL;
            if (dllXInput) {
                // XInput importada direto: aponta para as funções do Niw Input
                novo = fn ? (void *)GetProcAddress(g_eu, fn) : (void *)GetProcAddress(g_eu, (LPCSTR)(ULONG_PTR)ord);
                if (novo) InterlockedExchange(&g_xinputUsado, 1);
            } else if (fn && si_ativo && (siTroca(fn) || siAcessor(fn) || !strcmp(fn, "SteamInternal_FindOrCreateUserInterface"))) {
                // Steam Input: o Niw Input responde no lugar da Steam
                if (!strcmp(fn, "SteamInternal_FindOrCreateUserInterface")) { if (!o_FindOrCreate) o_FindOrCreate = (PFindOrCreate)iat->u1.Function; novo = (void *)n_FindOrCreate; }
                else if (siAcessor(fn)) novo = siAcessor(fn) == (void *)1 ? (void *)si_AcessorInput : (void *)si_AcessorCtrl;
                else novo = siTroca(fn);
            } else {
                for (int i = 0; i < qt; i++) if ((fn && t[i].nome && strcmp(fn, t[i].nome) == 0) || (!fn && !t[i].nome && t[i].ordinal == ord && ehXInput(dll))) {
                    if (t[i].orig && !*t[i].orig) *t[i].orig = (void *)iat->u1.Function;
                    novo = t[i].novo;
                    break;
                }
            }
            if (!novo || (void *)iat->u1.Function == novo) continue;
            DWORD velho;
            if (VirtualProtect(&iat->u1.Function, sizeof(void *), PAGE_READWRITE, &velho)) {
                iat->u1.Function = (ULONG_PTR)novo;
                VirtualProtect(&iat->u1.Function, sizeof(void *), velho, &velho);
            }
        }
    }
}

static Troca g_trocas[48];
static int g_nTrocas;
static CRITICAL_SECTION g_csGanchos;

static void trocaEmTodos(void) {
    EnterCriticalSection(&g_csGanchos);
    HMODULE mods[1024]; DWORD n = 0;
    if (K32EnumProcessModules(GetCurrentProcess(), mods, sizeof mods, &n))
        for (DWORD i = 0; i < n / sizeof(HMODULE) && i < 1024; i++)
            if (!moduloDoSistema(mods[i])) trocaNoModulo(mods[i], g_trocas, g_nTrocas);
    LeaveCriticalSection(&g_csGanchos);
}

static HMODULE depoisDeCarregar(HMODULE m) {
    if (m && !moduloDoSistema(m)) trocaEmTodos(); // módulo novo do jogo (e o que ele trouxe junto)
    return m;
}

// ---------------------------------------------------------------- funções trocadas
static HMODULE marcaXInput(void) { if (InterlockedExchange(&g_xinputUsado, 1) == 0) logf_("o jogo pediu a XInput: recebeu a do Niw Input"); return g_eu; }
static int ehOverlay(const WCHAR *n) { const WCHAR *b = wcsrchr(n, L'\\'); b = b ? b + 1 : n; return _wcsnicmp(b, L"gameoverlayrenderer", 19) == 0; }
static HMODULE semOverlay(void) { static LONG uma; if (InterlockedExchange(&uma, 1) == 0) logf_("camada da Steam (overlay/Steam Input) mantida fora do jogo"); SetLastError(ERROR_MOD_NOT_FOUND); return NULL; }

static HMODULE WINAPI n_LoadLibraryA(LPCSTR n) {
    if (opt_depurar && n) logf_("LoadLibraryA %s", n); if (opt_controle && n && ehXInput(n)) return marcaXInput(); if (n && opt_semOverlay) { WCHAR w[MAX_PATH]; MultiByteToWideChar(CP_ACP, 0, n, -1, w, MAX_PATH); if (ehOverlay(w)) return semOverlay(); } return depoisDeCarregar(o_LoadLibraryA(n)); }
static HMODULE WINAPI n_LoadLibraryW(LPCWSTR n) {
    if (opt_depurar && n) logf_("LoadLibraryW %ls", n); if (opt_controle && n && ehXInputW(n)) return marcaXInput(); if (n && opt_semOverlay && ehOverlay(n)) return semOverlay(); return depoisDeCarregar(o_LoadLibraryW(n)); }
static HMODULE WINAPI n_LoadLibraryExA(LPCSTR n, HANDLE f, DWORD fl) {
    if (opt_depurar && n) logf_("LoadLibraryExA %s (0x%lx)", n, fl); if (opt_controle && n && ehXInput(n) && !(fl & (LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE))) return marcaXInput(); if (n && opt_semOverlay) { WCHAR w[MAX_PATH]; MultiByteToWideChar(CP_ACP, 0, n, -1, w, MAX_PATH); if (ehOverlay(w)) return semOverlay(); } return depoisDeCarregar(o_LoadLibraryExA(n, f, fl)); }
static HMODULE WINAPI n_LoadLibraryExW(LPCWSTR n, HANDLE f, DWORD fl) {
    if (opt_depurar && n) logf_("LoadLibraryExW %ls (0x%lx)", n, fl); if (opt_controle && n && ehXInputW(n) && !(fl & (LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE))) return marcaXInput(); if (n && opt_semOverlay && ehOverlay(n)) return semOverlay(); return depoisDeCarregar(o_LoadLibraryExW(n, f, fl)); }

static HRESULT WINAPI n_RoGetActivationFactory(void *hstr, REFIID iid, void **f) {
    if (opt_bloquearWgi && !o_WindowsGetStringRawBuffer) { HMODULE cb = GetModuleHandleW(L"combase.dll"); if (cb) o_WindowsGetStringRawBuffer = (PWindowsGetStringRawBuffer)o_GetProcAddress(cb, "WindowsGetStringRawBuffer"); }
    if (opt_bloquearWgi && o_WindowsGetStringRawBuffer) {
        UINT32 len = 0;
        PCWSTR nome = o_WindowsGetStringRawBuffer(hstr, &len);
        if (opt_depurar && nome) logf_("RoGetActivationFactory %ls", nome);
        if (nome && _wcsnicmp(nome, L"Windows.Gaming.Input.", 21) == 0) {
            if (InterlockedIncrement(&g_wgiBloqueado) == 1) logf_("Windows.Gaming.Input bloqueada para o jogo usar a XInput (%ls)", nome);
            if (f) *f = NULL;
            return (HRESULT)0x80040154; // REGDB_E_CLASSNOTREG: "não disponível"
        }
    }
    return o_RoGetActivationFactory ? o_RoGetActivationFactory(hstr, iid, f) : E_NOTIMPL;
}

static FARPROC WINAPI n_GetProcAddress(HMODULE m, LPCSTR n) {
    FARPROC r = o_GetProcAddress(m, n);
    if (!r || !n || IS_INTRESOURCE(n)) return r;
    { FARPROC e = entradaPorNome(m, n, r); if (e != r) return e; }
    if (si_ativo) {
        void *t = siTroca(n);
        if (t) return (FARPROC)t;
        void *a = siAcessor(n);
        if (a) return a == (void *)1 ? (FARPROC)si_AcessorInput : (FARPROC)si_AcessorCtrl;
        if (!strcmp(n, "SteamInternal_FindOrCreateUserInterface")) { if (!o_FindOrCreate) o_FindOrCreate = (PFindOrCreate)r; return (FARPROC)n_FindOrCreate; }
    }
    if (strcmp(n, "RoGetActivationFactory") == 0) {
        if (!o_RoGetActivationFactory) o_RoGetActivationFactory = (PRoGetActivationFactory)r;
        return (FARPROC)n_RoGetActivationFactory;
    }
    // alguém abriu a XInput do sistema pelo caminho completo: entrega as nossas funções
    if (_strnicmp(n, "XInput", 6) == 0 && m != g_eu) { WCHAR p[MAX_PATH]; GetModuleFileNameW(m, p, MAX_PATH); if (ehXInputW(p)) { FARPROC nosso = GetProcAddress(g_eu, n); if (nosso) return nosso; } }
    return r;
}

// esconder o controle PlayStation original? Automático: só se o jogo já usa a XInput (senão é suporte nativo)
static int deveEsconder(void) {
    if (opt_esconderPs == 2) return 1;
    if (opt_esconderPs == 0 || g_nativo) return 0;
    if (g_xinputUsado) return 1;
    if (InterlockedExchange(&g_nativo, 1) == 0) logf_("o jogo lê o controle PlayStation sozinho (suporte nativo): o Niw Input não se mete");
    return 0;
}

static HANDLE WINAPI n_CreateFileW(LPCWSTR p, DWORD a, DWORD s, LPSECURITY_ATTRIBUTES sa, DWORD c, DWORD fl, HANDLE t) {
    if (caminhoSony(p) && deveEsconder()) { if (InterlockedIncrement(&g_escondidos) == 1) logf_("controle PlayStation original escondido do jogo (o jogo vê o do Niw Input)"); SetLastError(ERROR_ACCESS_DENIED); return INVALID_HANDLE_VALUE; }
    return o_CreateFileW(p, a, s, sa, c, fl, t);
}
static HANDLE WINAPI n_CreateFileA(LPCSTR p, DWORD a, DWORD s, LPSECURITY_ATTRIBUTES sa, DWORD c, DWORD fl, HANDLE t) {
    if (p) { WCHAR w[600]; MultiByteToWideChar(CP_ACP, 0, p, -1, w, 600); if (caminhoSony(w) && deveEsconder()) { SetLastError(ERROR_ACCESS_DENIED); return INVALID_HANDLE_VALUE; } }
    return o_CreateFileA(p, a, s, sa, c, fl, t);
}

static int rawSony(HANDLE dev) {
    RID_DEVICE_INFO info; UINT tam = sizeof info; info.cbSize = sizeof info;
    if (GetRawInputDeviceInfoW(dev, RIDI_DEVICEINFO, &info, &tam) == (UINT)-1) return 0;
    if (info.dwType != RIM_TYPEHID || info.hid.dwVendorId != 0x054C) return 0;
    return tipoPorId((USHORT)info.hid.dwVendorId, (USHORT)info.hid.dwProductId) != 0;
}

static UINT WINAPI n_GetRawInputDeviceList(PRAWINPUTDEVICELIST l, PUINT n, UINT tam) {
    if (!o_GetRawInputDeviceList) o_GetRawInputDeviceList = (PGetRawInputDeviceList)o_GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetRawInputDeviceList");
    UINT r = o_GetRawInputDeviceList(l, n, tam);
    if (!l || r == (UINT)-1 || !(g_xinputUsado && !g_nativo && opt_esconderPs) ) return r;
    UINT k = 0;
    for (UINT i = 0; i < r; i++) if (!rawSony(l[i].hDevice)) l[k++] = l[i];
    return k;
}

static UINT WINAPI n_GetRawInputData(HRAWINPUT h, UINT cmd, LPVOID d, PUINT tam, UINT hdr) {
    if (!o_GetRawInputData) o_GetRawInputData = (PGetRawInputData)o_GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetRawInputData");
    UINT r = o_GetRawInputData(h, cmd, d, tam, hdr);
    rawLido(cmd, d, r);
    if (opt_esconderPs && g_xinputUsado && !g_nativo && d && r != (UINT)-1 && r >= sizeof(RAWINPUTHEADER)) {
        RAWINPUTHEADER *ri = (RAWINPUTHEADER *)d;
        if (ri->dwType == RIM_TYPEHID && rawSony(ri->hDevice)) { SetLastError(ERROR_INVALID_HANDLE); return (UINT)-1; }
    }
    return r;
}

// injeta o Niw Input num processo criado suspenso (mesma arquitetura: APC com LoadLibraryW; outra: ajudante)
static void injetaEm(PROCESS_INFORMATION *pi) {
    WCHAR dll[MAX_PATH]; GetModuleFileNameW(g_eu, dll, MAX_PATH);
    BOOL wow = FALSE; IsWow64Process(pi->hProcess, &wow);
    BOOL euWow = FALSE; IsWow64Process(GetCurrentProcess(), &euWow);
    if (wow == euWow) {
        SIZE_T n = (lstrlenW(dll) + 1) * sizeof(WCHAR);
        void *rem = VirtualAllocEx(pi->hProcess, NULL, n, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        if (rem && WriteProcessMemory(pi->hProcess, rem, dll, n, NULL))
            QueueUserAPC((PAPCFUNC)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW"), pi->hThread, (ULONG_PTR)rem);
        logf_("processo filho %lu recebeu o Niw Input", pi->dwProcessId);
    } else {
        // arquitetura diferente: o ajudante da outra arquitetura faz a injeção (pasta ..\x86 ou ..\x64)
        WCHAR aj[MAX_PATH], cmd[MAX_PATH * 2];
        lstrcpyW(aj, g_pasta);
        WCHAR *b = wcsrchr(aj, L'\\'); if (b) *b = 0;
        wsprintfW(cmd, L"\"%s\\%s\\niwinput-iniciar.exe\" --injetar %lu %lu", aj, wow ? L"x86" : L"x64", pi->dwProcessId, pi->dwThreadId);
        STARTUPINFOW si; PROCESS_INFORMATION p2; memset(&si, 0, sizeof si); si.cb = sizeof si;
        if (o_CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &p2)) {
            WaitForSingleObject(p2.hProcess, 10000); CloseHandle(p2.hProcess); CloseHandle(p2.hThread);
        }
        logf_("processo filho %lu (%s bits) recebeu o Niw Input pelo ajudante", pi->dwProcessId, wow ? "32" : "64");
    }
}

static BOOL WINAPI n_CreateProcessW(LPCWSTR app, LPWSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta, BOOL inh, DWORD fl, LPVOID env, LPCWSTR dir, LPSTARTUPINFOW si, LPPROCESS_INFORMATION pi) {
    BOOL ok = o_CreateProcessW(app, cmd, pa, ta, inh, fl | CREATE_SUSPENDED, env, dir, si, pi);
    if (ok) { injetaEm(pi); if (!(fl & CREATE_SUSPENDED)) ResumeThread(pi->hThread); }
    return ok;
}
static BOOL WINAPI n_CreateProcessA(LPCSTR app, LPSTR cmd, LPSECURITY_ATTRIBUTES pa, LPSECURITY_ATTRIBUTES ta, BOOL inh, DWORD fl, LPVOID env, LPCSTR dir, LPSTARTUPINFOA si, LPPROCESS_INFORMATION pi) {
    BOOL ok = o_CreateProcessA(app, cmd, pa, ta, inh, fl | CREATE_SUSPENDED, env, dir, si, pi);
    if (ok) { injetaEm(pi); if (!(fl & CREATE_SUSPENDED)) ResumeThread(pi->hThread); }
    return ok;
}

// ---------------------------------------------------------------- ligar
static void ligaGanchos(void) {
    InitializeCriticalSection(&g_csGanchos);
    HMODULE k32 = GetModuleHandleW(L"kernel32.dll");
    o_LoadLibraryA = (PLoadLibraryA)GetProcAddress(k32, "LoadLibraryA");
    o_LoadLibraryW = (PLoadLibraryW)GetProcAddress(k32, "LoadLibraryW");
    o_LoadLibraryExA = (PLoadLibraryExA)GetProcAddress(k32, "LoadLibraryExA");
    o_LoadLibraryExW = (PLoadLibraryExW)GetProcAddress(k32, "LoadLibraryExW");
    o_GetProcAddress = (PGetProcAddress)GetProcAddress(k32, "GetProcAddress");
    o_CreateFileW = (PCreateFileW)GetProcAddress(k32, "CreateFileW");
    o_CreateFileA = (PCreateFileA)GetProcAddress(k32, "CreateFileA");
    o_CreateProcessW = (PCreateProcessW)GetProcAddress(k32, "CreateProcessW");
    o_CreateProcessA = (PCreateProcessA)GetProcAddress(k32, "CreateProcessA");
    Troca t[] = {
        {"LoadLibraryA", 0, (void *)n_LoadLibraryA, NULL},
        {"LoadLibraryW", 0, (void *)n_LoadLibraryW, NULL},
        {"LoadLibraryExA", 0, (void *)n_LoadLibraryExA, NULL},
        {"LoadLibraryExW", 0, (void *)n_LoadLibraryExW, NULL},
        {"GetProcAddress", 0, (void *)n_GetProcAddress, NULL},
        {"RoGetActivationFactory", 0, (void *)n_RoGetActivationFactory, (void **)&o_RoGetActivationFactory},
        {"CreateFileW", 0, (void *)n_CreateFileW, NULL},
        {"CreateFileA", 0, (void *)n_CreateFileA, NULL},
        {"CreateProcessW", 0, (void *)n_CreateProcessW, NULL},
        {"CreateProcessA", 0, (void *)n_CreateProcessA, NULL},
        {"GetRawInputDeviceList", 0, (void *)n_GetRawInputDeviceList, (void **)&o_GetRawInputDeviceList},
        {"GetRawInputData", 0, (void *)n_GetRawInputData, (void **)&o_GetRawInputData},
    };
    g_nTrocas = sizeof t / sizeof t[0];
    memcpy(g_trocas, t, sizeof t);
    // só o overlay: troca apenas o CreateProcess (os processos filhos também recebem o overlay)
    if (!opt_controle) { g_nTrocas = 2; g_trocas[0] = t[8]; g_trocas[1] = t[9]; }
    // jogo já aberto (Steam): o launcher entra sozinho nos processos que interessam; filhos (ffmpeg…) ficam de fora
    if (g_tarde) g_nTrocas = 0;
    trocaEmTodos();
}
