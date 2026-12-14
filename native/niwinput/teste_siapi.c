// "Jogo de mentira" para testar a imitação do Steam Input do Niw Input, sem precisar de um jogo de verdade.
// Fala com o Steam Input como os jogos falam:
//   1) C++ (Unreal): SteamInternal_FindOrCreateUserInterface + funções da tabela (chamadas pelos atalhos
//      planos da própria steam_api64.dll, achados direto na tabela de exportação, sem passar por ganchos);
//   2) C# / Unity: funções planas importadas (SteamAPI_ISteamInput_*).
// Uso (aberto pelo niwinput-iniciar, com NIWINPUT_SIAPI apontando para o mapa do jogo):
//   teste_siapi.exe <conjunto> <acao_digital> <acao_analogica> [segundos ao vivo]
// Precisa da steam_api64.dll (original da Valve) na mesma pasta. Saída: JSON por linha.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <string.h>

typedef unsigned __int64 u64;
#pragma pack(push, 1)
typedef struct { BYTE bState, bActive; } Dig;
typedef struct { int eMode; float x, y; BYTE bActive; } Ana;
#pragma pack(pop)

// importadas de verdade (o Niw Input troca estas na tabela de importação, como faria num jogo C#)
__declspec(dllimport) void *__cdecl SteamInternal_FindOrCreateUserInterface(int user, const char *ver);
__declspec(dllimport) void *__cdecl SteamAPI_SteamInput_v001(void);
__declspec(dllimport) BOOL __cdecl SteamAPI_ISteamInput_Init(void *s, BOOL b);
__declspec(dllimport) int __cdecl SteamAPI_ISteamInput_GetConnectedControllers(void *s, u64 *h);
__declspec(dllimport) u64 __cdecl SteamAPI_ISteamInput_GetActionSetHandle(void *s, const char *n);
__declspec(dllimport) void __cdecl SteamAPI_ISteamInput_ActivateActionSet(void *s, u64 h, u64 set);
__declspec(dllimport) u64 __cdecl SteamAPI_ISteamInput_GetDigitalActionHandle(void *s, const char *n);
__declspec(dllimport) u64 __cdecl SteamAPI_ISteamInput_GetAnalogActionHandle(void *s, const char *n);
__declspec(dllimport) Dig __cdecl SteamAPI_ISteamInput_GetDigitalActionData(void *s, u64 h, u64 a);
__declspec(dllimport) Ana __cdecl SteamAPI_ISteamInput_GetAnalogActionData(void *s, u64 h, u64 a);
__declspec(dllimport) int __cdecl SteamAPI_ISteamInput_GetInputTypeForHandle(void *s, u64 h);
__declspec(dllimport) int __cdecl SteamAPI_ISteamInput_GetDigitalActionOrigins(void *s, u64 h, u64 set, u64 a, int *o);

// atalho plano achado direto na tabela de exportação (sem GetProcAddress, que o Niw Input troca)
static void *exporta(HMODULE m, const char *nome) {
    BYTE *b = (BYTE *)m;
    IMAGE_NT_HEADERS *nt = (IMAGE_NT_HEADERS *)(b + ((IMAGE_DOS_HEADER *)b)->e_lfanew);
    IMAGE_EXPORT_DIRECTORY *ex = (IMAGE_EXPORT_DIRECTORY *)(b + nt->OptionalHeader.DataDirectory[0].VirtualAddress);
    DWORD *n = (DWORD *)(b + ex->AddressOfNames), *f = (DWORD *)(b + ex->AddressOfFunctions); WORD *o = (WORD *)(b + ex->AddressOfNameOrdinals);
    for (DWORD i = 0; i < ex->NumberOfNames; i++) if (!strcmp((char *)(b + n[i]), nome)) return b + f[o[i]];
    return NULL;
}

int main(int argc, char **argv) {
    const char *conj = argc > 1 ? argv[1] : "MenuControls", *dig = argc > 2 ? argv[2] : "_PAD_A_", *ana = argc > 3 ? argv[3] : "_AN_STICK_L_";
    int vivo = argc > 4 ? atoi(argv[4]) : 0;
    HMODULE api = GetModuleHandleA("steam_api64.dll");
    Sleep(800); // tempo para o Niw Input achar o controle

    // ---- 1) caminho C++: objeto + tabela (pelos atalhos planos originais da Valve, que pulam para a tabela)
    void *obj = SteamInternal_FindOrCreateUserInterface(0, "SteamInput001");
    typedef BOOL(__cdecl * PInit)(void *, BOOL); typedef int(__cdecl * PConn)(void *, u64 *); typedef u64(__cdecl * PNome)(void *, const char *);
    typedef void(__cdecl * PAtiva)(void *, u64, u64); typedef Dig(__cdecl * PDig)(void *, u64, u64); typedef Ana(__cdecl * PAna)(void *, u64, u64); typedef int(__cdecl * PTipo)(void *, u64);
    PInit vInit = (PInit)exporta(api, "SteamAPI_ISteamInput_Init");
    PConn vConn = (PConn)exporta(api, "SteamAPI_ISteamInput_GetConnectedControllers");
    PNome vSet = (PNome)exporta(api, "SteamAPI_ISteamInput_GetActionSetHandle"), vDigH = (PNome)exporta(api, "SteamAPI_ISteamInput_GetDigitalActionHandle"), vAnaH = (PNome)exporta(api, "SteamAPI_ISteamInput_GetAnalogActionHandle");
    PAtiva vAtiva = (PAtiva)exporta(api, "SteamAPI_ISteamInput_ActivateActionSet");
    PDig vDig = (PDig)exporta(api, "SteamAPI_ISteamInput_GetDigitalActionData"); PAna vAna = (PAna)exporta(api, "SteamAPI_ISteamInput_GetAnalogActionData");
    PTipo vTipo = (PTipo)exporta(api, "SteamAPI_ISteamInput_GetInputTypeForHandle");
    u64 hs[16] = {0};
    BOOL ok = obj && vInit(obj, FALSE);
    int n = ok ? vConn(obj, hs) : -1;
    u64 set = ok ? vSet(obj, conj) : 0, dh = ok ? vDigH(obj, dig) : 0, ah = ok ? vAnaH(obj, ana) : 0;
    if (n > 0) vAtiva(obj, hs[0], set);
    Dig d = {0}; Ana a = {0};
    if (n > 0) { d = vDig(obj, hs[0], dh); a = vAna(obj, hs[0], ah); }
    printf("{\"caminho\":\"tabela\",\"objeto\":%s,\"init\":%d,\"controles\":%d,\"tipo\":%d,\"conjunto\":%llu,\"digital\":%llu,\"analogico\":%llu,\"digAtivo\":%d,\"digApertado\":%d,\"anaAtivo\":%d,\"anaModo\":%d,\"x\":%.3f,\"y\":%.3f}\n",
           obj ? "true" : "false", ok, n, n > 0 ? vTipo(obj, hs[0]) : -1, set, dh, ah, d.bActive, d.bState, a.bActive, a.eMode, a.x, a.y);

    // ---- 2) caminho C#: funções planas importadas
    void *si = SteamAPI_SteamInput_v001();
    SteamAPI_ISteamInput_Init(si, FALSE);
    int n2 = SteamAPI_ISteamInput_GetConnectedControllers(si, hs);
    u64 set2 = SteamAPI_ISteamInput_GetActionSetHandle(si, conj), dh2 = SteamAPI_ISteamInput_GetDigitalActionHandle(si, dig), ah2 = SteamAPI_ISteamInput_GetAnalogActionHandle(si, ana);
    if (n2 > 0) SteamAPI_ISteamInput_ActivateActionSet(si, hs[0], set2);
    Dig d2 = {0}; Ana a2 = {0}; int orig[8] = {0}, no = 0;
    if (n2 > 0) { d2 = SteamAPI_ISteamInput_GetDigitalActionData(si, hs[0], dh2); a2 = SteamAPI_ISteamInput_GetAnalogActionData(si, hs[0], ah2); no = SteamAPI_ISteamInput_GetDigitalActionOrigins(si, hs[0], set2, dh2, orig); }
    printf("{\"caminho\":\"plano\",\"controles\":%d,\"tipo\":%d,\"conjunto\":%llu,\"digital\":%llu,\"analogico\":%llu,\"digAtivo\":%d,\"digApertado\":%d,\"anaAtivo\":%d,\"anaModo\":%d,\"origens\":%d,\"origem1\":%d}\n",
           n2, n2 > 0 ? SteamAPI_ISteamInput_GetInputTypeForHandle(si, hs[0]) : -1, set2, dh2, ah2, d2.bActive, d2.bState, a2.bActive, a2.eMode, no, orig[0]);
    fflush(stdout);

    // ---- modo ao vivo: mostra a ação digital e o analógico (para testar apertando o controle)
    for (int t = 0; t < vivo * 10 && n2 > 0; t++) {
        Dig x = SteamAPI_ISteamInput_GetDigitalActionData(si, hs[0], dh2); Ana y = SteamAPI_ISteamInput_GetAnalogActionData(si, hs[0], ah2);
        printf("{\"%s\":%d,\"%s\":[%.2f,%.2f]}\n", dig, x.bState, ana, y.x, y.y); fflush(stdout);
        Sleep(100);
    }
    return 0;
}
