// Niw Input — o "Steam Input" próprio do Niw Game Launcher, sem depender da Steam.
//
// É uma DLL que se passa pela XInput do Windows (xinput1_4 / xinput1_3 / xinput9_1_0). O launcher coloca
// cópias dela na pasta do jogo; o Windows carrega a da pasta do jogo antes da do sistema. Quando o jogo
// pergunta pelos controles de Xbox:
//   - os controles XInput de verdade (Xbox) são repassados da XInput do sistema;
//   - os controles PlayStation (DualSense, DualSense Edge, DualShock 4; USB e Bluetooth) são lidos direto
//     pelo HID e entregues como controles de Xbox, com vibração e luz.
// Configuração opcional em niw-input.ini (mesma pasta). Registro em niw-input.log (mesma pasta).
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <setupapi.h>
#include <hidsdi.h>
#include <hidpi.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <wctype.h>
#include <psapi.h>

#define NIW_VERSAO "1.0.0"
#define MAX_PADS 4

// ---- tipos da XInput (copiados do SDK para não depender do xinput.h) ----
typedef struct { WORD wButtons; BYTE bLeftTrigger, bRightTrigger; SHORT sThumbLX, sThumbLY, sThumbRX, sThumbRY; } NIW_GAMEPAD;
typedef struct { DWORD dwPacketNumber; NIW_GAMEPAD Gamepad; } NIW_STATE;
typedef struct { WORD wLeftMotorSpeed, wRightMotorSpeed; } NIW_VIBRATION;
typedef struct { BYTE Type, SubType; WORD Flags; NIW_GAMEPAD Gamepad; NIW_VIBRATION Vibration; } NIW_CAPS;
typedef struct { NIW_CAPS Capabilities; WORD VendorId, ProductId, VersionNumber; WORD unk1; DWORD unk2; } NIW_CAPS_EX;
typedef struct { BYTE BatteryType, BatteryLevel; } NIW_BATTERY;
typedef struct { WORD VirtualKey; WCHAR Unicode; WORD Flags; BYTE UserIndex, HidCode; } NIW_KEYSTROKE;

#define BTN_DPAD_UP 0x0001
#define BTN_DPAD_DOWN 0x0002
#define BTN_DPAD_LEFT 0x0004
#define BTN_DPAD_RIGHT 0x0008
#define BTN_START 0x0010
#define BTN_BACK 0x0020
#define BTN_LTHUMB 0x0040
#define BTN_RTHUMB 0x0080
#define BTN_LB 0x0100
#define BTN_RB 0x0200
#define BTN_GUIDE 0x0400
#define BTN_A 0x1000
#define BTN_B 0x2000
#define BTN_X 0x4000
#define BTN_Y 0x8000

// ---- XInput do sistema (repasse dos controles de Xbox de verdade) ----
typedef DWORD(WINAPI *PGetState)(DWORD, NIW_STATE *);
typedef DWORD(WINAPI *PSetState)(DWORD, NIW_VIBRATION *);
typedef DWORD(WINAPI *PGetCaps)(DWORD, DWORD, NIW_CAPS *);
typedef DWORD(WINAPI *PGetCapsEx)(DWORD, DWORD, DWORD, NIW_CAPS_EX *);
typedef void(WINAPI *PEnable)(BOOL);
typedef DWORD(WINAPI *PGetBattery)(DWORD, BYTE, NIW_BATTERY *);
typedef DWORD(WINAPI *PGetKeystroke)(DWORD, DWORD, NIW_KEYSTROKE *);
typedef DWORD(WINAPI *PGetAudioIds)(DWORD, LPWSTR, UINT *, LPWSTR, UINT *);
typedef DWORD(WINAPI *PGetDSound)(DWORD, GUID *, GUID *);

static HMODULE g_sys;
static PGetState sys_GetState, sys_GetStateEx;
static PSetState sys_SetState;
static PGetCaps sys_GetCaps;
static PGetCapsEx sys_GetCapsEx;
static PEnable sys_Enable;
static PGetBattery sys_GetBattery;
static PGetKeystroke sys_GetKeystroke;
static PGetAudioIds sys_GetAudioIds;
static PGetDSound sys_GetDSound;

// ---- controles PlayStation lidos pelo HID ----
enum { TIPO_DS4 = 1, TIPO_DUALSENSE = 2 };
typedef struct {
    int usado, tipo, bluetooth;
    HANDLE h;
    WCHAR caminho[512];
    USHORT tamEntrada, tamSaida;
    NIW_GAMEPAD pad;      // último estado lido
    BYTE bruto2, bruto3;  // bytes originais (Create, touchpad) para o Steam Input
    DWORD pacote;
    volatile LONG vivo;   // 0 quando o leitor terminou (controle desligado)
    NIW_VIBRATION vib, vibEnviada;
    BYTE seqBt;
    HANDLE thread;
    ULONGLONG ultimaSaida;
} Pad;

static Pad g_pads[MAX_PADS];
static CRITICAL_SECTION g_cs;
static volatile LONG g_iniciado;
static BOOL g_habilitado = TRUE;
static WCHAR g_pasta[MAX_PATH];
static WCHAR g_log[MAX_PATH];
static char g_exe[MAX_PATH];

// opções (niw-input.ini)
static int opt_ativo = 1, opt_log = 1, opt_trocarAB = 0, opt_vibracao = 100;
static int opt_esconderReais = 0; // 1 = não repassa os controles XInput do sistema
static BYTE opt_cor[3] = {0xF4, 0x72, 0xB6}; // rosa do launcher

// estatísticas para o registro
static volatile LONG g_chamadas, g_chamadasConectado;
static volatile LONG g_padsVistos;
static volatile LONG g_algumBotao;
static volatile LONG g_nativo; // definida de novo em ganchos.c (definição provisória do C)

// ------------------------------------------------------------------ registro
static void logf_(const char *fmt, ...) {
    if (!opt_log) return;
    WCHAR *p = g_log;
    HANDLE f = CreateFileW(p, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f == INVALID_HANDLE_VALUE) return;
    // arquivo grande demais: recomeça
    LARGE_INTEGER sz;
    if (GetFileSizeEx(f, &sz) && sz.QuadPart > 512 * 1024) { CloseHandle(f); f = CreateFileW(p, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, 0, NULL); if (f == INVALID_HANDLE_VALUE) return; }
    char buf[1024];
    SYSTEMTIME t; GetLocalTime(&t);
    int n = sprintf_s(buf, sizeof buf, "%04d-%02d-%02d %02d:%02d:%02d [%lu] ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, GetCurrentProcessId());
    va_list a; va_start(a, fmt);
    n += vsprintf_s(buf + n, sizeof buf - n, fmt, a);
    va_end(a);
    buf[n++] = '\r'; buf[n++] = '\n';
    DWORD w; WriteFile(f, buf, n, &w, NULL);
    CloseHandle(f);
}

// ------------------------------------------------------------------ configuração
static int envInt(const WCHAR *n, int padrao) { WCHAR v[32]; return GetEnvironmentVariableW(n, v, 32) ? _wtoi(v) : padrao; }

static void lerIni(void) {
    WCHAR ini[MAX_PATH];
    wsprintfW(ini, L"%s\\niw-input.ini", g_pasta);
    opt_ativo = GetPrivateProfileIntW(L"niwinput", L"ativo", 1, ini);
    opt_log = GetPrivateProfileIntW(L"niwinput", L"log", 1, ini);
    opt_trocarAB = GetPrivateProfileIntW(L"niwinput", L"trocarAB", 0, ini);
    opt_vibracao = GetPrivateProfileIntW(L"niwinput", L"vibracao", 100, ini);
    opt_esconderReais = GetPrivateProfileIntW(L"niwinput", L"esconderXboxReais", 0, ini);
    WCHAR cor[16];
    GetPrivateProfileStringW(L"niwinput", L"cor", L"F472B6", cor, 16, ini);
    unsigned long v = wcstoul(cor, NULL, 16);
    // o launcher passa as opções por variáveis de ambiente (modo injetado; valem também para os processos filhos)
    if (GetEnvironmentVariableW(L"NIWINPUT_COR", cor, 16)) v = wcstoul(cor, NULL, 16);
    opt_cor[0] = (BYTE)(v >> 16); opt_cor[1] = (BYTE)(v >> 8); opt_cor[2] = (BYTE)v;
    opt_trocarAB = envInt(L"NIWINPUT_TROCARAB", opt_trocarAB);
    opt_vibracao = envInt(L"NIWINPUT_VIBRACAO", opt_vibracao);
    opt_esconderReais = envInt(L"NIWINPUT_ESCONDER_XBOX", opt_esconderReais);
}

// ------------------------------------------------------------------ CRC32 (relatórios Bluetooth da Sony)
static DWORD crc32_(const BYTE *d, size_t n, DWORD crc) {
    crc = ~crc;
    for (size_t i = 0; i < n; i++) {
        crc ^= d[i];
        for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1)));
    }
    return ~crc;
}
static void poeCrcBt(BYTE *r, size_t tam) {
    BYTE semente = 0xA2;
    DWORD c = crc32_(&semente, 1, 0);
    c = crc32_(r, tam - 4, c);
    r[tam - 4] = (BYTE)c; r[tam - 3] = (BYTE)(c >> 8); r[tam - 2] = (BYTE)(c >> 16); r[tam - 1] = (BYTE)(c >> 24);
}

// ------------------------------------------------------------------ conversão PlayStation -> Xbox
static SHORT eixo(BYTE v, int inverter) {
    int x = ((int)v - 128) * 257;
    if (inverter) x = -x - 1;
    if (x > 32767) x = 32767;
    if (x < -32768) x = -32768;
    return (SHORT)x;
}

// b: ponteiro para LX (os 4 eixos seguidos); botoes: byte do direcional+face; botoes2; botoes3; l2; r2
static __declspec(thread) BYTE t_b2, t_b3;
static void montaPad(NIW_GAMEPAD *p, const BYTE *eixos, BYTE b1, BYTE b2, BYTE b3, BYTE l2, BYTE r2) {
    WORD w = 0;
    t_b2 = b2; t_b3 = b3;
    switch (b1 & 0x0F) {
        case 0: w |= BTN_DPAD_UP; break;
        case 1: w |= BTN_DPAD_UP | BTN_DPAD_RIGHT; break;
        case 2: w |= BTN_DPAD_RIGHT; break;
        case 3: w |= BTN_DPAD_RIGHT | BTN_DPAD_DOWN; break;
        case 4: w |= BTN_DPAD_DOWN; break;
        case 5: w |= BTN_DPAD_DOWN | BTN_DPAD_LEFT; break;
        case 6: w |= BTN_DPAD_LEFT; break;
        case 7: w |= BTN_DPAD_LEFT | BTN_DPAD_UP; break;
    }
    WORD a = BTN_A, b = BTN_B, x = BTN_X, y = BTN_Y;
    if (opt_trocarAB) { a = BTN_B; b = BTN_A; x = BTN_Y; y = BTN_X; }
    if (b1 & 0x10) w |= x;   // quadrado
    if (b1 & 0x20) w |= a;   // X (cruz)
    if (b1 & 0x40) w |= b;   // bolinha
    if (b1 & 0x80) w |= y;   // triângulo
    if (b2 & 0x01) w |= BTN_LB;
    if (b2 & 0x02) w |= BTN_RB;
    if (b2 & 0x10) w |= BTN_BACK;  // Create / Share
    if (b2 & 0x20) w |= BTN_START; // Options
    if (b2 & 0x40) w |= BTN_LTHUMB;
    if (b2 & 0x80) w |= BTN_RTHUMB;
    if (b3 & 0x01) w |= BTN_GUIDE; // botão PS
    if (b3 & 0x02) w |= BTN_BACK;  // clique no touchpad também vale como Back
    p->wButtons = w;
    p->sThumbLX = eixo(eixos[0], 0);
    p->sThumbLY = eixo(eixos[1], 1);
    p->sThumbRX = eixo(eixos[2], 0);
    p->sThumbRY = eixo(eixos[3], 1);
    p->bLeftTrigger = l2;
    p->bRightTrigger = r2;
}

// interpreta um relatório de entrada; devolve 1 se entendeu
static int interpreta(Pad *pd, const BYTE *r, DWORD n) {
    NIW_GAMEPAD g;
    if (pd->tipo == TIPO_DUALSENSE) {
        if (r[0] == 0x01 && n >= 11 && !pd->bluetooth) { // USB completo
            montaPad(&g, r + 1, r[8], r[9], r[10], r[5], r[6]);
        } else if (r[0] == 0x31 && n >= 12) {             // Bluetooth completo (1 byte a mais no começo)
            montaPad(&g, r + 2, r[9], r[10], r[11], r[6], r[7]);
        } else if (r[0] == 0x01 && n >= 10) {             // Bluetooth simples (antes de ativar o modo completo)
            montaPad(&g, r + 1, r[5], r[6], r[7], r[8], r[9]);
        } else return 0;
    } else {
        if (r[0] == 0x01 && n >= 10) {                    // DS4 USB, ou Bluetooth simples
            montaPad(&g, r + 1, r[5], r[6], r[7], r[8], r[9]);
        } else if (r[0] == 0x11 && n >= 12) {             // DS4 Bluetooth completo (2 bytes a mais)
            montaPad(&g, r + 3, r[7], r[8], r[9], r[10], r[11]);
        } else return 0;
    }
    EnterCriticalSection(&g_cs);
    pd->bruto2 = t_b2; pd->bruto3 = t_b3;
    if (memcmp(&g, &pd->pad, sizeof g) != 0) { pd->pad = g; pd->pacote++; if (g.wButtons) g_algumBotao = 1; }
    LeaveCriticalSection(&g_cs);
    return 1;
}

// ------------------------------------------------------------------ saída: vibração e luz
static void enviaSaida(Pad *pd) {
    BYTE r[96];
    memset(r, 0, sizeof r);
    NIW_VIBRATION v = pd->vib;
    BYTE grande = (BYTE)((v.wLeftMotorSpeed >> 8) * opt_vibracao / 100);
    BYTE pequeno = (BYTE)((v.wRightMotorSpeed >> 8) * opt_vibracao / 100);
    DWORD tam = 0;
    if (pd->tipo == TIPO_DUALSENSE) {
        BYTE *c;
        if (pd->bluetooth) { r[0] = 0x31; r[1] = (BYTE)((pd->seqBt++ & 0x0F) << 4); c = r + 2; tam = 78; }
        else { r[0] = 0x02; c = r + 1; tam = 48; }
        c[0] = 0x03;          // vibração compatível (motores) ligada
        c[1] = 0x04 | 0x10;   // luz e LEDs de jogador
        c[2] = pequeno;       // motor da direita (leve)
        c[3] = grande;        // motor da esquerda (forte)
        c[38] = 0x02;         // permite mudar a luz
        c[43] = 0x04;         // LED do jogador 1 (o do meio)
        c[44] = opt_cor[0]; c[45] = opt_cor[1]; c[46] = opt_cor[2];
        if (pd->bluetooth) poeCrcBt(r, tam);
    } else {
        if (pd->bluetooth) {
            r[0] = 0x11; r[1] = 0xC0; r[3] = 0x07;
            r[6] = pequeno; r[7] = grande; r[8] = opt_cor[0]; r[9] = opt_cor[1]; r[10] = opt_cor[2];
            tam = 78; poeCrcBt(r, tam);
        } else {
            r[0] = 0x05; r[1] = 0x07;
            r[4] = pequeno; r[5] = grande; r[6] = opt_cor[0]; r[7] = opt_cor[1]; r[8] = opt_cor[2];
            tam = 32;
        }
    }
    if (pd->tamSaida && tam > pd->tamSaida && !pd->bluetooth) tam = pd->tamSaida;
    OVERLAPPED ov; memset(&ov, 0, sizeof ov);
    ov.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    DWORD w = 0;
    if (!WriteFile(pd->h, r, tam, &w, &ov) && GetLastError() == ERROR_IO_PENDING) {
        if (WaitForSingleObject(ov.hEvent, 200) != WAIT_OBJECT_0) CancelIo(pd->h);
    }
    CloseHandle(ov.hEvent);
    pd->vibEnviada = v;
    pd->ultimaSaida = GetTickCount64();
}

// ------------------------------------------------------------------ leitor de cada controle
static DWORD WINAPI leitor(LPVOID arg) {
    Pad *pd = (Pad *)arg;
    BYTE buf[600];
    OVERLAPPED ov; memset(&ov, 0, sizeof ov);
    ov.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    // Bluetooth: pedir o relatório de calibração liga o modo completo (com gatilhos analógicos e vibração)
    if (pd->bluetooth) {
        BYTE f[80]; memset(f, 0, sizeof f);
        f[0] = pd->tipo == TIPO_DUALSENSE ? 0x05 : 0x02;
        HidD_GetFeature(pd->h, f, pd->tipo == TIPO_DUALSENSE ? 41 : 37);
    }
    enviaSaida(pd); // acende a luz rosa: mostra que o Niw Input pegou o controle
    int falhas = 0;
    while (pd->vivo) {
        DWORD n = 0;
        ResetEvent(ov.hEvent);
        BOOL ok = ReadFile(pd->h, buf, pd->tamEntrada ? pd->tamEntrada : sizeof buf, &n, &ov);
        if (!ok && GetLastError() == ERROR_IO_PENDING) {
            DWORD w = WaitForSingleObject(ov.hEvent, 100);
            if (w == WAIT_TIMEOUT) {
                // sem dados agora: aproveita para mandar a vibração que mudou
                if (memcmp(&pd->vib, &pd->vibEnviada, sizeof pd->vib) != 0) { CancelIo(pd->h); WaitForSingleObject(ov.hEvent, 50); enviaSaida(pd); }
                else { CancelIo(pd->h); WaitForSingleObject(ov.hEvent, 50); }
                continue;
            }
            ok = GetOverlappedResult(pd->h, &ov, &n, FALSE);
        }
        if (!ok) {
            if (++falhas > 20) break; // controle desligado ou desconectado
            Sleep(20);
            continue;
        }
        falhas = 0;
        interpreta(pd, buf, n);
        if (memcmp(&pd->vib, &pd->vibEnviada, sizeof pd->vib) != 0 || GetTickCount64() - pd->ultimaSaida > 3000) enviaSaida(pd);
    }
    CloseHandle(ov.hEvent);
    EnterCriticalSection(&g_cs);
    CloseHandle(pd->h);
    pd->h = INVALID_HANDLE_VALUE;
    pd->usado = 0;
    LeaveCriticalSection(&g_cs);
    logf_("controle desconectado: %s", pd->tipo == TIPO_DUALSENSE ? "DualSense" : "DualShock 4");
    return 0;
}

// ------------------------------------------------------------------ procura de controles
static int tipoPorId(USHORT vid, USHORT pid) {
    if (vid != 0x054C) return 0;
    switch (pid) {
        case 0x0CE6: case 0x0DF2: return TIPO_DUALSENSE;              // DualSense, DualSense Edge
        case 0x05C4: case 0x09CC: case 0x0BA0: return TIPO_DS4;        // DS4 v1, v2, adaptador sem fio
    }
    return 0;
}

static void procura(void) {
    static const GUID hidGuid = {0x4D1E55B2, 0xF16F, 0x11CF, {0x88, 0xCB, 0x00, 0x11, 0x11, 0x00, 0x00, 0x30}};
    HDEVINFO set = SetupDiGetClassDevsW(&hidGuid, NULL, NULL, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
    if (set == INVALID_HANDLE_VALUE) return;
    SP_DEVICE_INTERFACE_DATA ifd; ifd.cbSize = sizeof ifd;
    for (DWORD i = 0; SetupDiEnumDeviceInterfaces(set, NULL, &hidGuid, i, &ifd); i++) {
        BYTE det[1024];
        PSP_DEVICE_INTERFACE_DETAIL_DATA_W d = (PSP_DEVICE_INTERFACE_DETAIL_DATA_W)det;
        d->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W);
        if (!SetupDiGetDeviceInterfaceDetailW(set, &ifd, d, sizeof det, NULL, NULL)) continue;
        // já aberto?
        int ja = 0;
        EnterCriticalSection(&g_cs);
        for (int k = 0; k < MAX_PADS; k++) if (g_pads[k].usado && lstrcmpiW(g_pads[k].caminho, d->DevicePath) == 0) ja = 1;
        LeaveCriticalSection(&g_cs);
        if (ja) continue;
        HANDLE h = CreateFileW(d->DevicePath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, NULL);
        if (h == INVALID_HANDLE_VALUE) continue;
        HIDD_ATTRIBUTES at; at.Size = sizeof at;
        int tipo = HidD_GetAttributes(h, &at) ? tipoPorId(at.VendorID, at.ProductID) : 0;
        if (!tipo) { CloseHandle(h); continue; }
        HIDP_CAPS caps; memset(&caps, 0, sizeof caps);
        PHIDP_PREPARSED_DATA pp;
        if (HidD_GetPreparsedData(h, &pp)) { HidP_GetCaps(pp, &caps); HidD_FreePreparsedData(pp); }
        // só a interface de jogo (Generic Desktop / Game Pad); o DualSense tem outras (áudio etc.)
        if (caps.UsagePage != 0x01 || (caps.Usage != 0x05 && caps.Usage != 0x04)) { CloseHandle(h); continue; }
        int bt = (tipo == TIPO_DUALSENSE) ? (caps.InputReportByteLength != 64) : (caps.InputReportByteLength != 64);
        EnterCriticalSection(&g_cs);
        int slot = -1;
        for (int k = 0; k < MAX_PADS; k++) if (!g_pads[k].usado) { slot = k; break; }
        if (slot < 0) { LeaveCriticalSection(&g_cs); CloseHandle(h); break; }
        Pad *pd = &g_pads[slot];
        memset(pd, 0, sizeof *pd);
        pd->usado = 1; pd->tipo = tipo; pd->bluetooth = bt; pd->h = h;
        lstrcpynW(pd->caminho, d->DevicePath, 512);
        pd->tamEntrada = caps.InputReportByteLength; pd->tamSaida = caps.OutputReportByteLength;
        pd->pad.sThumbLX = pd->pad.sThumbLY = pd->pad.sThumbRX = pd->pad.sThumbRY = 0;
        pd->vivo = 1;
        LeaveCriticalSection(&g_cs);
        InterlockedIncrement(&g_padsVistos);
        logf_("controle encontrado: %s por %s (relatório de %u bytes)", tipo == TIPO_DUALSENSE ? "DualSense" : "DualShock 4", bt ? "Bluetooth" : "USB", caps.InputReportByteLength);
        pd->thread = CreateThread(NULL, 0, leitor, pd, 0, NULL);
    }
    SetupDiDestroyDeviceInfoList(set);
}

static DWORD WINAPI gerente(LPVOID unused) {
    (void)unused;
    ULONGLONG ultimoResumo = GetTickCount64() - 22000; // primeiro resumo depois de ~8 s
    for (;;) {
        procura();
        Sleep(2000);
        if (GetTickCount64() - ultimoResumo > 30000) {
            ultimoResumo = GetTickCount64();
            { int reais = 0; if (sys_GetState) for (DWORD i = 0; i < 4; i++) { NIW_STATE st; if (sys_GetState(i, &st) == ERROR_SUCCESS) reais++; }
              int nossos = 0; for (int i = 0; i < MAX_PADS; i++) if (g_pads[i].usado) nossos++;
              logf_("resumo: o jogo consultou os controles %ld vezes (%ld com controle conectado); botões apertados até agora: %s; controles do Niw Input: %d; controles XInput do sistema: %d", g_chamadas, g_chamadasConectado, g_algumBotao ? "sim" : "não", g_nativo ? 0 : nossos, reais); }
        }
    }
}

static void carregaSistema(void) {
    WCHAR p[MAX_PATH];
    GetSystemDirectoryW(p, MAX_PATH);
    lstrcatW(p, L"\\xinput1_4.dll");
    g_sys = LoadLibraryW(p);
    if (!g_sys) { GetSystemDirectoryW(p, MAX_PATH); lstrcatW(p, L"\\xinput1_3.dll"); g_sys = LoadLibraryW(p); }
    if (!g_sys) return;
    sys_GetState = (PGetState)GetProcAddress(g_sys, "XInputGetState");
    sys_GetStateEx = (PGetState)GetProcAddress(g_sys, (LPCSTR)100);
    sys_SetState = (PSetState)GetProcAddress(g_sys, "XInputSetState");
    sys_GetCaps = (PGetCaps)GetProcAddress(g_sys, "XInputGetCapabilities");
    sys_GetCapsEx = (PGetCapsEx)GetProcAddress(g_sys, (LPCSTR)108);
    sys_Enable = (PEnable)GetProcAddress(g_sys, "XInputEnable");
    sys_GetBattery = (PGetBattery)GetProcAddress(g_sys, "XInputGetBatteryInformation");
    sys_GetKeystroke = (PGetKeystroke)GetProcAddress(g_sys, "XInputGetKeystroke");
    sys_GetAudioIds = (PGetAudioIds)GetProcAddress(g_sys, "XInputGetAudioDeviceIds");
    sys_GetDSound = (PGetDSound)GetProcAddress(g_sys, "XInputGetDSoundAudioDeviceGuids");
}

// inicia na primeira chamada (fora do DllMain, que não pode criar threads com segurança)
static void inicia(void) {
    if (g_iniciado == 2) return;
    if (InterlockedCompareExchange(&g_iniciado, 1, 0) != 0) { while (g_iniciado != 2) Sleep(1); return; }
    lerIni();
    carregaSistema();
    logf_("Niw Input %s carregado em %s (%s bits); ativo=%d", NIW_VERSAO, g_exe, sizeof(void *) == 8 ? "64" : "32", opt_ativo);
    if (opt_ativo) { procura(); CreateThread(NULL, 0, gerente, NULL, 0, NULL); }
    InterlockedExchange(&g_iniciado, 2);
}

#include "siapi.c"
#include "ganchos.c"
#include "overlay.c"

// ------------------------------------------------------------------ mapa de posições: Xbox reais primeiro, depois os nossos
// pos -> (real >= 0) ou (nosso: -1 - indice)
static int mapa(DWORD user) {
    int reais[4], nReais = 0;
    if (!opt_esconderReais && sys_GetState) {
        // o resultado da XInput do sistema muda pouco; guarda por 1 s (consultar posição vazia é lento)
        static ULONGLONG quando; static int cache[4], nCache;
        ULONGLONG agora = GetTickCount64();
        if (agora - quando > 1000) {
            nCache = 0;
            for (DWORD i = 0; i < 4; i++) { NIW_STATE s; if (sys_GetState(i, &s) == ERROR_SUCCESS) cache[nCache++] = (int)i; }
            quando = agora;
        }
        nReais = nCache; memcpy(reais, cache, sizeof reais);
    }
    if ((int)user < nReais) return reais[user];
    int alvo = (int)user - nReais;
    if (g_nativo) return -100;
    int k = 0;
    for (int i = 0; i < MAX_PADS; i++) if (g_pads[i].usado) { if (k == alvo) return -1 - i; k++; }
    return -100;
}

static DWORD estado(DWORD user, NIW_STATE *s, int ex) {
    if (!s) return ERROR_BAD_ARGUMENTS;
    inicia();
    InterlockedIncrement(&g_chamadas);
    if (user >= 4) return ERROR_BAD_ARGUMENTS;
    int m = mapa(user);
    if (m >= 0) {
        DWORD r = (ex && sys_GetStateEx) ? sys_GetStateEx((DWORD)m, s) : sys_GetState((DWORD)m, s);
        if (r == ERROR_SUCCESS) InterlockedIncrement(&g_chamadasConectado);
        return r;
    }
    if (m == -100 || !opt_ativo) return ERROR_DEVICE_NOT_CONNECTED;
    Pad *pd = &g_pads[-1 - m];
    EnterCriticalSection(&g_cs);
    s->dwPacketNumber = pd->pacote;
    s->Gamepad = pd->pad;
    LeaveCriticalSection(&g_cs);
    if (!ex) s->Gamepad.wButtons &= ~BTN_GUIDE; // o botão PS só aparece na versão estendida (como no Xbox)
    if (!g_habilitado) memset(&s->Gamepad, 0, sizeof s->Gamepad);
    InterlockedIncrement(&g_chamadasConectado);
    return ERROR_SUCCESS;
}

// ------------------------------------------------------------------ funções exportadas (as mesmas da XInput)
__declspec(dllexport) DWORD WINAPI XInputGetState(DWORD user, NIW_STATE *s) { return padBloqueado(estado(user, s, 0), s); } // menu do overlay aberto: o jogo vê o controle parado
__declspec(dllexport) DWORD WINAPI XInputGetStateEx(DWORD user, NIW_STATE *s) { return padBloqueado(estado(user, s, 1), s); }

__declspec(dllexport) DWORD WINAPI XInputSetState(DWORD user, NIW_VIBRATION *v) {
    inicia();
    if (user >= 4 || !v) return ERROR_BAD_ARGUMENTS;
    int m = mapa(user);
    if (m >= 0) return sys_SetState ? sys_SetState((DWORD)m, v) : ERROR_DEVICE_NOT_CONNECTED;
    if (m == -100 || !opt_ativo) return ERROR_DEVICE_NOT_CONNECTED;
    if (g_habilitado) g_pads[-1 - m].vib = *v;
    return ERROR_SUCCESS;
}

static void capsPadrao(NIW_CAPS *c) {
    memset(c, 0, sizeof *c);
    c->Type = 1; c->SubType = 1; c->Flags = 0;
    c->Gamepad.wButtons = 0xF3FF; c->Gamepad.bLeftTrigger = c->Gamepad.bRightTrigger = 0xFF;
    c->Gamepad.sThumbLX = c->Gamepad.sThumbLY = c->Gamepad.sThumbRX = c->Gamepad.sThumbRY = (SHORT)0xFFC0;
    c->Vibration.wLeftMotorSpeed = c->Vibration.wRightMotorSpeed = 0xFFFF;
}

__declspec(dllexport) DWORD WINAPI XInputGetCapabilities(DWORD user, DWORD flags, NIW_CAPS *c) {
    inicia();
    if (user >= 4 || !c) return ERROR_BAD_ARGUMENTS;
    int m = mapa(user);
    if (m >= 0) return sys_GetCaps ? sys_GetCaps((DWORD)m, flags, c) : ERROR_DEVICE_NOT_CONNECTED;
    if (m == -100 || !opt_ativo) return ERROR_DEVICE_NOT_CONNECTED;
    capsPadrao(c);
    return ERROR_SUCCESS;
}

__declspec(dllexport) DWORD WINAPI XInputGetCapabilitiesEx(DWORD unk, DWORD user, DWORD flags, NIW_CAPS_EX *c) {
    inicia();
    if (user >= 4 || !c) return ERROR_BAD_ARGUMENTS;
    int m = mapa(user);
    if (m >= 0) return sys_GetCapsEx ? sys_GetCapsEx(unk, (DWORD)m, flags, c) : ERROR_DEVICE_NOT_CONNECTED;
    if (m == -100 || !opt_ativo) return ERROR_DEVICE_NOT_CONNECTED;
    memset(c, 0, sizeof *c);
    capsPadrao(&c->Capabilities);
    c->VendorId = 0x045E; c->ProductId = 0x028E; c->VersionNumber = 0x0114; // aparece como um controle de Xbox 360
    return ERROR_SUCCESS;
}

__declspec(dllexport) void WINAPI XInputEnable(BOOL enable) {
    inicia();
    g_habilitado = enable;
    if (sys_Enable) sys_Enable(enable);
    if (!enable) for (int i = 0; i < MAX_PADS; i++) if (g_pads[i].usado) memset(&g_pads[i].vib, 0, sizeof g_pads[i].vib);
}

__declspec(dllexport) DWORD WINAPI XInputGetBatteryInformation(DWORD user, BYTE dev, NIW_BATTERY *b) {
    inicia();
    if (user >= 4 || !b) return ERROR_BAD_ARGUMENTS;
    int m = mapa(user);
    if (m >= 0) return sys_GetBattery ? sys_GetBattery((DWORD)m, dev, b) : ERROR_DEVICE_NOT_CONNECTED;
    if (m == -100) return ERROR_DEVICE_NOT_CONNECTED;
    b->BatteryType = 1; b->BatteryLevel = 3; // com fio, cheio
    return ERROR_SUCCESS;
}

__declspec(dllexport) DWORD WINAPI XInputGetKeystroke(DWORD user, DWORD res, NIW_KEYSTROKE *k) {
    inicia();
    if (!k) return ERROR_BAD_ARGUMENTS;
    if (g_menuAberto) return ERROR_EMPTY; // menu do overlay aberto: nenhum botão chega ao jogo
    if (user == 0xFF) return sys_GetKeystroke ? sys_GetKeystroke(user, res, k) : ERROR_EMPTY;
    if (user >= 4) return ERROR_BAD_ARGUMENTS;
    int m = mapa(user);
    if (m >= 0) return sys_GetKeystroke ? sys_GetKeystroke((DWORD)m, res, k) : ERROR_EMPTY;
    return m == -100 ? ERROR_DEVICE_NOT_CONNECTED : ERROR_EMPTY;
}

__declspec(dllexport) DWORD WINAPI XInputGetAudioDeviceIds(DWORD user, LPWSTR r, UINT *rc, LPWSTR c, UINT *cc) {
    inicia();
    int m = user < 4 ? mapa(user) : -100;
    if (m >= 0 && sys_GetAudioIds) return sys_GetAudioIds((DWORD)m, r, rc, c, cc);
    if (rc) *rc = 0; if (cc) *cc = 0;
    return m == -100 ? ERROR_DEVICE_NOT_CONNECTED : ERROR_SUCCESS;
}

__declspec(dllexport) DWORD WINAPI XInputGetDSoundAudioDeviceGuids(DWORD user, GUID *r, GUID *c) {
    inicia();
    int m = user < 4 ? mapa(user) : -100;
    if (m >= 0 && sys_GetDSound) return sys_GetDSound((DWORD)m, r, c);
    if (r) memset(r, 0, sizeof *r); if (c) memset(c, 0, sizeof *c);
    return m == -100 ? ERROR_DEVICE_NOT_CONNECTED : ERROR_SUCCESS;
}

__declspec(dllexport) DWORD WINAPI XInputWaitForGuideButton(DWORD user, DWORD flags, void *p) { (void)user; (void)flags; (void)p; return ERROR_SUCCESS; }
__declspec(dllexport) DWORD WINAPI XInputCancelGuideButtonWait(DWORD user) { (void)user; return ERROR_SUCCESS; }
__declspec(dllexport) DWORD WINAPI XInputPowerOffController(DWORD user) { (void)user; return ERROR_SUCCESS; }

// para a ferramenta de teste e o launcher: quantos controles PlayStation o Niw Input está lendo
__declspec(dllexport) DWORD WINAPI NiwInputInfo(int *pads, int *reais) {
    inicia();
    int n = 0;
    for (int i = 0; i < MAX_PADS; i++) if (g_pads[i].usado) n++;
    if (pads) *pads = n;
    if (reais) { int r = 0; if (sys_GetState) for (DWORD i = 0; i < 4; i++) { NIW_STATE s; if (sys_GetState(i, &s) == ERROR_SUCCESS) r++; } *reais = r; }
    return 1;
}

// Jogo que já estava aberto (aberto pela Steam ou por fora do launcher): o niwinput-iniciar --anexar põe a DLL
// no processo e chama esta função numa thread do jogo, com as opções "NOME=valor|NOME=valor". Só o overlay
// entra (o controle fica com quem abriu o jogo).
static volatile LONG g_anexado;
static int g_jaIniciado; // a DLL entrou pelo launcher na abertura do jogo (com as opções)
__declspec(dllexport) DWORD WINAPI NiwInputAnexar(LPVOID p) {
    if (!g_injetado || InterlockedExchange(&g_anexado, 1)) return 0;
    if (g_jaIniciado) return 0; // já entrou pelo launcher na abertura
    WCHAR cfg[2048]; lstrcpynW(cfg, p ? (const WCHAR *)p : L"", 2048);
    for (WCHAR *ctx = NULL, *t = wcstok_s(cfg, L"|", &ctx); t; t = wcstok_s(NULL, L"|", &ctx)) {
        WCHAR *ig = wcschr(t, L'=');
        if (ig) { *ig = 0; SetEnvironmentVariableW(t, ig + 1); }
    }
    SetEnvironmentVariableW(L"NIWINPUT_CONTROLE", L"0");
    if (!GetEnvironmentVariableW(L"NIWINPUT_LOG", g_log, MAX_PATH)) return 0;
    opt_log = envInt(L"NIWINPUT_LOG_LIGADO", 1);
    opt_controle = 0;
    g_tarde = 1;
    ligaGanchos();
    ligaOverlay();
    logf_("Niw Input %s entrou em %s (%s bits, jogo já aberto; só o overlay, FPS=%d)", NIW_VERSAO, g_exe, sizeof(void *) == 8 ? "64" : "32", opt_fps);
    return 1;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD motivo, LPVOID res) {
    (void)res;
    if (motivo == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(inst);
        InitializeCriticalSection(&g_cs);
        GetModuleFileNameW(inst, g_pasta, MAX_PATH);
        WCHAR *b = wcsrchr(g_pasta, L'\\'); if (b) *b = 0;
        char exe[MAX_PATH]; GetModuleFileNameA(NULL, exe, MAX_PATH);
        char *e = strrchr(exe, '\\'); lstrcpynA(g_exe, e ? e + 1 : exe, MAX_PATH);
        g_eu = inst;
        // registro: onde o launcher pedir; senão ao lado da DLL (modo pasta do jogo)
        if (!GetEnvironmentVariableW(L"NIWINPUT_LOG", g_log, MAX_PATH)) wsprintfW(g_log, L"%s\\niw-input.log", g_pasta);
        // injetado = carregado com o próprio nome (niwinput.dll); na pasta do jogo ele se chama xinput*.dll
        WCHAR eu[MAX_PATH]; GetModuleFileNameW(inst, eu, MAX_PATH);
        WCHAR *nb = wcsrchr(eu, L'\\');
        g_injetado = _wcsnicmp(nb ? nb + 1 : eu, L"niwinput", 8) == 0;
        if (g_injetado && !GetEnvironmentVariableW(L"NIWINPUT_LOG", NULL, 0)) {
            // posta num jogo que já estava aberto (jogos da Steam): espera o NiwInputAnexar com as opções
            opt_log = 0;
        } else if (g_injetado) {
            opt_log = envInt(L"NIWINPUT_LOG_LIGADO", 1);
            opt_esconderPs = envInt(L"NIWINPUT_ESCONDER_PS", 1);
            opt_bloquearWgi = envInt(L"NIWINPUT_BLOQUEAR_WGI", 1);
            opt_depurar = envInt(L"NIWINPUT_DEPURAR", 0);
            opt_semOverlay = envInt(L"NIWINPUT_SEM_OVERLAY", 0);
            g_jaIniciado = 1;
            opt_controle = envInt(L"NIWINPUT_CONTROLE", 1);
            if (opt_controle) siLiga();
            ligaGanchos();
            ligaOverlay();
            logf_("Niw Input %s entrou em %s (%s bits, modo injetado; controle=%d, esconder PS=%d, bloquear WGI=%d, FPS=%d)", NIW_VERSAO, g_exe, sizeof(void *) == 8 ? "64" : "32", opt_controle, opt_esconderPs, opt_bloquearWgi, opt_fps);
        }
    } else if (motivo == DLL_PROCESS_DETACH) {
        logf_("jogo fechou: consultou os controles %ld vezes (%ld com controle conectado); controles PlayStation vistos: %ld", g_chamadas, g_chamadasConectado, g_padsVistos);
    }
    return TRUE;
}
