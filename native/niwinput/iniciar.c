// Abre um jogo com o Niw Input dentro (injeção na criação do processo, sem mexer nos arquivos do jogo).
// Uso:
//   niwinput-iniciar.exe [--dir <pasta>] [--esperar] -- <exe> [argumentos...]
//   niwinput-iniciar.exe --injetar <pid> <tid>      (processo já criado e suspenso; usado entre 32 e 64 bits)
//   niwinput-iniciar.exe --anexar <pid> "NOME=valor|NOME=valor"   (jogo já aberto: só o overlay)
// A DLL usada é a niwinput.dll da mesma pasta deste exe (a arquitetura tem que ser a mesma do jogo).
// Saída: "pid=<n>" na primeira linha. Com --esperar, só termina quando o jogo fechar (código de saída do jogo).
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <psapi.h>

static WCHAR dll[MAX_PATH];

static int injeta(HANDLE proc, HANDLE thread) {
    SIZE_T n = (lstrlenW(dll) + 1) * sizeof(WCHAR);
    void *rem = VirtualAllocEx(proc, NULL, n, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!rem || !WriteProcessMemory(proc, rem, dll, n, NULL)) return 0;
    // "early bird": a chamada roda quando o processo começa, antes do código do jogo
    return QueueUserAPC((PAPCFUNC)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW"), thread, (ULONG_PTR)rem) != 0;
}

// remonta a linha de comando a partir dos argumentos depois de "--"
static void junta(WCHAR *dst, size_t cap, int argc, WCHAR **argv, int de) {
    dst[0] = 0;
    for (int i = de; i < argc; i++) {
        if (i > de) wcscat_s(dst, cap, L" ");
        int aspas = wcschr(argv[i], L' ') || wcschr(argv[i], L'\t') || !argv[i][0];
        if (aspas) wcscat_s(dst, cap, L"\"");
        wcscat_s(dst, cap, argv[i]);
        if (aspas) wcscat_s(dst, cap, L"\"");
    }
}

// endereço da niwinput.dll dentro de outro processo (NULL = não está lá)
static HMODULE moduloRemoto(HANDLE p) {
    HMODULE mods[1024]; DWORD n = 0;
    if (!K32EnumProcessModulesEx(p, mods, sizeof mods, &n, LIST_MODULES_ALL)) return NULL;
    for (DWORD i = 0; i < n / sizeof(HMODULE) && i < 1024; i++) {
        WCHAR nome[MAX_PATH];
        if (K32GetModuleBaseNameW(p, mods[i], nome, MAX_PATH) && _wcsicmp(nome, L"niwinput.dll") == 0) return mods[i];
    }
    return NULL;
}

static int rodaRemoto(HANDLE p, LPTHREAD_START_ROUTINE f, const void *dado, SIZE_T tam) {
    void *rem = VirtualAllocEx(p, NULL, tam, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!rem || !WriteProcessMemory(p, rem, dado, tam, NULL)) return 0;
    HANDLE t = CreateRemoteThread(p, NULL, 0, f, rem, 0, NULL);
    if (!t) return 0;
    int ok = WaitForSingleObject(t, 15000) == WAIT_OBJECT_0;
    CloseHandle(t);
    return ok;
}

// jogo que já está aberto (como o RivaTuner faz): põe a DLL no processo e liga só o overlay
static int anexa(DWORD pid, const WCHAR *cfg) {
    HANDLE p = OpenProcess(PROCESS_CREATE_THREAD | PROCESS_QUERY_INFORMATION | PROCESS_VM_OPERATION | PROCESS_VM_WRITE | PROCESS_VM_READ, FALSE, pid);
    if (!p) { printf("erro=sem acesso ao jogo (%lu; aberto como administrador?)\n", GetLastError()); return 6; }
    BOOL wow = FALSE, euWow = FALSE;
    IsWow64Process(p, &wow); IsWow64Process(GetCurrentProcess(), &euWow);
    if (wow != euWow) { CloseHandle(p); printf("erro=arquitetura diferente (use o niwinput-iniciar de %s bits)\n", wow ? "32" : "64"); return 5; }
    HMODULE base = moduloRemoto(p);
    if (base) printf("ja=1\n");
    else {
        if (!rodaRemoto(p, (LPTHREAD_START_ROUTINE)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "LoadLibraryW"), dll, (lstrlenW(dll) + 1) * sizeof(WCHAR)) || !(base = moduloRemoto(p))) {
            CloseHandle(p); printf("erro=o jogo não aceitou a DLL\n"); return 7;
        }
    }
    // a função fica à mesma distância do começo da DLL aqui e lá (carregada aqui sem rodar nada)
    HMODULE local = LoadLibraryExW(dll, NULL, DONT_RESOLVE_DLL_REFERENCES);
    FARPROC f = local ? GetProcAddress(local, "NiwInputAnexar") : NULL;
    if (!f) { CloseHandle(p); printf("erro=DLL sem NiwInputAnexar\n"); return 8; }
    LPTHREAD_START_ROUTINE rf = (LPTHREAD_START_ROUTINE)((ULONG_PTR)base + ((ULONG_PTR)f - (ULONG_PTR)local));
    int ok = rodaRemoto(p, rf, cfg, (lstrlenW(cfg) + 1) * sizeof(WCHAR));
    CloseHandle(p);
    printf("anexado=%d\n", ok);
    return ok ? 0 : 9;
}

int wmain(int argc, WCHAR **argv) {
    GetModuleFileNameW(NULL, dll, MAX_PATH);
    WCHAR *b = wcsrchr(dll, L'\\'); if (b) b[1] = 0;
    wcscat_s(dll, MAX_PATH, L"niwinput.dll");
    if (GetFileAttributesW(dll) == INVALID_FILE_ATTRIBUTES) { printf("erro=DLL do Niw Input não encontrada\n"); return 2; }

    if (argc >= 3 && wcscmp(argv[1], L"--anexar") == 0) return anexa((DWORD)_wtoi(argv[2]), argc >= 4 ? argv[3] : L"");
    if (argc >= 4 && wcscmp(argv[1], L"--injetar") == 0) {
        DWORD pid = (DWORD)_wtoi(argv[2]), tid = (DWORD)_wtoi(argv[3]);
        HANDLE p = OpenProcess(PROCESS_VM_OPERATION | PROCESS_VM_WRITE | PROCESS_QUERY_INFORMATION, FALSE, pid);
        HANDLE t = OpenThread(THREAD_SET_CONTEXT, FALSE, tid);
        int ok = p && t && injeta(p, t);
        if (p) CloseHandle(p);
        if (t) CloseHandle(t);
        return ok ? 0 : 3;
    }

    const WCHAR *dir = NULL; int esperar = 0, i = 1;
    for (; i < argc; i++) {
        if (wcscmp(argv[i], L"--dir") == 0 && i + 1 < argc) dir = argv[++i];
        else if (wcscmp(argv[i], L"--esperar") == 0) esperar = 1;
        else if (wcscmp(argv[i], L"--") == 0) { i++; break; }
        else break;
    }
    if (i >= argc) { printf("erro=uso: niwinput-iniciar [--dir pasta] [--esperar] -- jogo.exe [args]\n"); return 1; }
    static WCHAR cmd[32768];
    junta(cmd, 32768, argc, argv, i);
    STARTUPINFOW si; PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof si); si.cb = sizeof si;
    if (!CreateProcessW(argv[i], cmd, NULL, NULL, FALSE, CREATE_SUSPENDED, NULL, dir, &si, &pi)) {
        printf("erro=não consegui abrir o jogo (%lu)\n", GetLastError());
        return 4;
    }
    BOOL wow = FALSE, euWow = FALSE;
    IsWow64Process(pi.hProcess, &wow); IsWow64Process(GetCurrentProcess(), &euWow);
    if (wow != euWow) {
        TerminateProcess(pi.hProcess, 1);
        printf("erro=arquitetura diferente (use o niwinput-iniciar de %s bits)\n", wow ? "32" : "64");
        return 5;
    }
    int ok = injeta(pi.hProcess, pi.hThread);
    ResumeThread(pi.hThread);
    printf("pid=%lu\ninjetado=%d\n", pi.dwProcessId, ok);
    fflush(stdout);
    DWORD codigo = 0;
    if (esperar) { WaitForSingleObject(pi.hProcess, INFINITE); GetExitCodeProcess(pi.hProcess, &codigo); }
    CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
    return esperar ? (int)codigo : 0;
}
