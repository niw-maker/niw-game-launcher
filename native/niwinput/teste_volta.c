// Teste: outro overlay (como o da Steam) troca o Present antes do Niw Input e troca de novo depois,
// guardando o nosso como "original". Antes da correção, um chamava o outro sem fim e o jogo fechava
// (pilha estourada: Schedule I e R.E.P.O. da online-fix, 21/12/2026).
// Uso: teste_volta.exe <caminho do niwinput.dll> [codigo]   (saída 0 = ok; 3 = círculo; 2 = erro)
// "codigo": como o overlay da Steam de verdade, o outro desvia o COMEÇO do Present da DXGI (não a vtable) e
// guarda o do Niw Input como original; a v0.26.1 ainda entrava em círculo assim.
// Compilar (prompt do VS, x64 ou x86): cl /O2 /MT /utf-8 teste_volta.c d3d11.lib dxguid.lib user32.lib
// Rodar com NIWINPUT_LOG apontando para um arquivo (a DLL entra como se o launcher a tivesse injetado).
#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <d3d11.h>
#include <stdio.h>

typedef HRESULT(STDMETHODCALLTYPE *PPresent)(IDXGISwapChain *, UINT, UINT);
static PPresent g_origOutro;      // o que o "outro overlay" guardou como original
static volatile LONG g_prof, g_maxProf, g_chamadas;

static HRESULT STDMETHODCALLTYPE outro_Present(IDXGISwapChain *sc, UINT s, UINT f) {
    LONG p = InterlockedIncrement(&g_prof);
    if (p > g_maxProf) g_maxProf = p;
    InterlockedIncrement(&g_chamadas);
    if (p > 50) { printf("ERRO: o Present entrou em círculo (profundidade %ld)\n", p); fflush(stdout); ExitProcess(3); }
    HRESULT r = g_origOutro(sc, s, f);
    InterlockedDecrement(&g_prof);
    return r;
}

static void troca(void **vt, int i, void *novo) {
    DWORD velho;
    VirtualProtect(&vt[i], sizeof(void *), PAGE_READWRITE, &velho);
    vt[i] = novo;
    VirtualProtect(&vt[i], sizeof(void *), velho, &velho);
}

static int doModulo(void *p, HMODULE m) {
    HMODULE x = NULL;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (LPCWSTR)p, &x);
    return x == m;
}

int wmain(int argc, wchar_t **argv) {
    if (argc < 2) { printf("uso: teste_volta.exe <niwinput.dll>\n"); return 2; }
    WNDCLASSW wc; memset(&wc, 0, sizeof wc);
    wc.lpfnWndProc = DefWindowProcW; wc.hInstance = GetModuleHandleW(NULL); wc.lpszClassName = L"TesteVolta";
    RegisterClassW(&wc);
    HWND w = CreateWindowExW(0, L"TesteVolta", L"Teste volta", WS_OVERLAPPEDWINDOW, 0, 0, 320, 240, NULL, NULL, wc.hInstance, NULL);
    ShowWindow(w, SW_SHOWMINNOACTIVE);
    DXGI_SWAP_CHAIN_DESC sd; memset(&sd, 0, sizeof sd);
    sd.BufferCount = 1; sd.BufferDesc.Width = 320; sd.BufferDesc.Height = 240; sd.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    sd.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; sd.OutputWindow = w; sd.SampleDesc.Count = 1; sd.Windowed = TRUE; sd.SwapEffect = DXGI_SWAP_EFFECT_DISCARD;
    IDXGISwapChain *sc = NULL; ID3D11Device *dev = NULL; ID3D11DeviceContext *ctx = NULL;
    if (FAILED(D3D11CreateDeviceAndSwapChain(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, NULL, 0, D3D11_SDK_VERSION, &sd, &sc, &dev, NULL, &ctx))) { printf("ERRO: sem Direct3D 11\n"); return 2; }
    void **vt = *(void ***)sc;

    // 1. o outro overlay troca primeiro
    g_origOutro = (PPresent)vt[8];
    troca(vt, 8, (void *)outro_Present);

    // 2. o Niw Input entra (como injetado pelo launcher, sem controle e sem launcher do outro lado)
    SetEnvironmentVariableW(L"NIWINPUT_CONTROLE", L"0");
    SetEnvironmentVariableW(L"NIWINPUT_FPS", L"1");
    SetEnvironmentVariableW(L"NIWINPUT_CANO", L"\\\\.\\pipe\\niw-teste-volta-inexistente");
    HMODULE niw = LoadLibraryW(argv[1]);
    if (!niw) { printf("ERRO: não carregou a DLL (%lu)\n", GetLastError()); return 2; }
    for (int i = 0; i < 100 && !doModulo(vt[8], niw); i++) Sleep(100);
    if (!doModulo(vt[8], niw)) { printf("ERRO: o Niw Input não trocou o Present\n"); return 2; }

    if (argc > 2 && !wcscmp(argv[2], L"codigo")) {
        // 3. o outro overlay desvia o começo do Present verdadeiro da DXGI e guarda o do Niw Input como original
        BYTE *real = (BYTE *)g_origOutro; DWORD velho;
        g_origOutro = (PPresent)vt[8];
        VirtualProtect(real, 16, PAGE_EXECUTE_READWRITE, &velho);
#ifdef _WIN64
        real[0] = 0xFF; real[1] = 0x25; *(DWORD *)(real + 2) = 0; *(void **)(real + 6) = (void *)outro_Present;
#else
        real[0] = 0xE9; *(LONG *)(real + 1) = (LONG)((BYTE *)outro_Present - (real + 5));
#endif
        VirtualProtect(real, 16, velho, &velho);
        FlushInstructionCache(GetCurrentProcess(), real, 16);
    } else {
        // 3. o outro overlay confere e troca de novo, guardando o do Niw Input como original
        g_origOutro = (PPresent)vt[8];
        troca(vt, 8, (void *)outro_Present);
    }
    // a janela fica minimizada: o Present verdadeiro da DXGI responde DXGI_STATUS_OCCLUDED; um caminho que
    // pulasse o Present (círculo cortado) responderia S_OK
    int reais = 0;

    // 4. o "jogo" apresenta alguns quadros
    for (int i = 0; i < 30; i++) {
        float azul[4] = { 0, 0, 1, 1 };
        ID3D11Texture2D *bb = NULL; ID3D11RenderTargetView *rtv = NULL;
        IDXGISwapChain_GetBuffer(sc, 0, &IID_ID3D11Texture2D, (void **)&bb);
        ID3D11Device_CreateRenderTargetView(dev, (ID3D11Resource *)bb, NULL, &rtv);
        ID3D11DeviceContext_ClearRenderTargetView(ctx, rtv, azul);
        ID3D11RenderTargetView_Release(rtv); ID3D11Texture2D_Release(bb);
        HRESULT hr = IDXGISwapChain_Present(sc, 0, 0);
        if (FAILED(hr)) { printf("ERRO: Present falhou (0x%08lX)\n", hr); return 2; }
        if (hr == DXGI_STATUS_OCCLUDED) reais++;
    }
    printf("30 quadros pedidos, %d passaram pelo Present verdadeiro; profundidade máxima do outro overlay = %ld (chamadas %ld)\n", reais, g_maxProf, g_chamadas);
    if (reais < 30) { printf("ERRO: os quadros não chegaram ao Present verdadeiro\n"); return 3; }
    return g_maxProf <= 2 ? 0 : 3;
}
