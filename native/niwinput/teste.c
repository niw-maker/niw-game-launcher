// Testador do Niw Input: carrega a DLL e mostra, como um jogo veria, os controles nas 4 posições do XInput.
// Uso: niwinput-teste.exe <caminho da DLL> [segundos]  (0 = até a entrada padrão fechar)
// Saída: uma linha JSON por leitura (a cada 50 ms), para o launcher desenhar o controle ao vivo.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>

typedef struct { WORD wButtons; BYTE bLeftTrigger, bRightTrigger; SHORT sThumbLX, sThumbLY, sThumbRX, sThumbRY; } GP;
typedef struct { DWORD dwPacketNumber; GP Gamepad; } ST;
typedef struct { WORD l, r; } VIB;
typedef DWORD(WINAPI *PGetState)(DWORD, ST *);
typedef DWORD(WINAPI *PSetState)(DWORD, VIB *);
typedef DWORD(WINAPI *PInfo)(int *, int *);

static volatile LONG fim;
static DWORD WINAPI vigiaEntrada(LPVOID u) {
    (void)u;
    char b[64]; DWORD n;
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    // linha "vibrar" na entrada faz o controle 1 vibrar meio segundo (teste de vibração)
    while (ReadFile(in, b, sizeof b, &n, NULL) && n > 0) { if (b[0] == 'v') InterlockedExchange(&fim, 2); }
    InterlockedExchange(&fim, 1);
    return 0;
}

int wmain(int argc, wchar_t **argv) {
    if (argc < 2) { printf("{\"erro\":\"uso: niwinput-teste <dll> [segundos]\"}\n"); return 1; }
    int seg = argc > 2 ? _wtoi(argv[2]) : 0;
    HMODULE m = LoadLibraryW(argv[1]);
    if (!m) { printf("{\"erro\":\"nao consegui carregar a DLL (%lu)\"}\n", GetLastError()); return 1; }
    PGetState gs = (PGetState)GetProcAddress(m, (LPCSTR)100);
    if (!gs) gs = (PGetState)GetProcAddress(m, "XInputGetState");
    PSetState ss = (PSetState)GetProcAddress(m, "XInputSetState");
    PInfo info = (PInfo)GetProcAddress(m, "NiwInputInfo");
    if (seg == 0) CreateThread(NULL, 0, vigiaEntrada, NULL, 0, NULL);
    ULONGLONG ate = GetTickCount64() + (ULONGLONG)seg * 1000, fimVib = 0;
    int primeira = 1;
    for (;;) {
        if (seg && GetTickCount64() > ate) break;
        if (fim == 1) break;
        if (fim == 2) { VIB v = {40000, 40000}; if (ss) ss(0, &v); fimVib = GetTickCount64() + 500; InterlockedExchange(&fim, 0); }
        if (fimVib && GetTickCount64() > fimVib) { VIB v = {0, 0}; if (ss) ss(0, &v); fimVib = 0; }
        int pads = -1, reais = -1;
        if (info) info(&pads, &reais);
        printf("{\"ps\":%d,\"xbox\":%d,\"posicoes\":[", pads, reais);
        for (DWORD i = 0; i < 4; i++) {
            ST s; DWORD r = gs(i, &s);
            if (i) printf(",");
            if (r != ERROR_SUCCESS) { printf("null"); continue; }
            printf("{\"b\":%u,\"lt\":%u,\"rt\":%u,\"lx\":%d,\"ly\":%d,\"rx\":%d,\"ry\":%d}", s.Gamepad.wButtons, s.Gamepad.bLeftTrigger, s.Gamepad.bRightTrigger,
                   s.Gamepad.sThumbLX, s.Gamepad.sThumbLY, s.Gamepad.sThumbRX, s.Gamepad.sThumbRY);
        }
        printf("]}\n");
        fflush(stdout);
        if (primeira) { primeira = 0; Sleep(600); continue; } // dá tempo da DLL achar os controles
        Sleep(50);
    }
    return 0;
}
