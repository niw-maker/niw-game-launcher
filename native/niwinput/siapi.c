// Niw Input — imitação do sistema de ações da Steam (Steam Input API / ISteamInput e o antigo ISteamController).
// Jogos como o BLEACH Rebirth of Souls não leem o controle direto: perguntam à Steam "a ação _PAD_A_ está
// apertada?". Aqui o Niw Input responde no lugar da Steam, usando o mapa oficial do jogo (o mesmo arquivo de
// configuração que a Steam baixaria; o launcher passa o caminho em NIWINPUT_SIAPI) e o controle lido pelo HID.
//
// Como o jogo chega ao Steam Input:
//   - C++ (Unreal etc.): SteamInternal_FindOrCreateUserInterface(usuario, "SteamInput006") devolve um objeto com
//     tabela de funções. A ordem das funções muda entre versões do SDK, então ela é lida da própria steam_api64.dll
//     do jogo: cada função exportada "SteamAPI_ISteamInput_<Metodo>" pula para a posição certa da tabela.
//   - C# / Unity (Steamworks.NET): chama direto as funções exportadas SteamAPI_ISteamInput_<Metodo>.
// Só 64 bits. Incluído por niwinput.c (depois de ganchos.c).

typedef unsigned __int64 u64;

// ---------------------------------------------------------------- leitura do arquivo VDF (texto com chaves)
typedef struct No { char *k, *v; struct No *f; int n, cap; } No;

static char *vdfTok(char **p) {
    char *s = *p;
    for (;;) {
        while (*s && (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n')) s++;
        if (s[0] == '/' && s[1] == '/') { while (*s && *s != '\n') s++; continue; }
        break;
    }
    if (!*s) { *p = s; return NULL; }
    if (*s == '{' || *s == '}') { static char ab[] = "{", fe[] = "}"; *p = s + 1; return *s == '{' ? ab : fe; }
    char *ini, *fim;
    if (*s == '"') { ini = ++s; while (*s && *s != '"') { if (*s == '\\' && s[1]) s++; s++; } fim = s; if (*s) s++; }
    else { ini = s; while (*s && !strchr(" \t\r\n{}\"", *s)) s++; fim = s; }
    size_t n = fim - ini;
    char *t = (char *)HeapAlloc(GetProcessHeap(), 0, n + 1);
    memcpy(t, ini, n); t[n] = 0;
    *p = s;
    return t;
}
static void vdfAdd(No *pai, No filho) {
    if (pai->n == pai->cap) { pai->cap = pai->cap ? pai->cap * 2 : 8; pai->f = pai->f ? (No *)HeapReAlloc(GetProcessHeap(), 0, pai->f, pai->cap * sizeof(No)) : (No *)HeapAlloc(GetProcessHeap(), 0, pai->cap * sizeof(No)); }
    pai->f[pai->n++] = filho;
}
static void vdfLe(char **p, No *pai) {
    for (;;) {
        char *k = vdfTok(p);
        if (!k || (k[0] == '}' && !k[1])) return;
        char *v = vdfTok(p);
        if (!v) return;
        No n; memset(&n, 0, sizeof n); n.k = k;
        if (v[0] == '{' && !v[1]) vdfLe(p, &n); else n.v = v;
        vdfAdd(pai, n);
    }
}
static No *filho(No *n, const char *k) { if (!n) return NULL; for (int i = 0; i < n->n; i++) if (_stricmp(n->f[i].k, k) == 0) return &n->f[i]; return NULL; }
static const char *valor(No *n, const char *k) { No *c = filho(n, k); return c && c->v ? c->v : ""; }

// ---------------------------------------------------------------- mapa do jogo
#define SI_MAX 256
typedef struct { char nome[64]; int camada; unsigned char dig[SI_MAX / 8], ana[SI_MAX / 8]; } Conj;
typedef struct { int conj; char fonte[24], entrada[24], modo[24]; int acao; } LigD;
typedef struct { int conj; char fonte[24]; int acao, modo; } LigA;

static char si_dig[SI_MAX][64], si_ana[SI_MAX][64];
static int si_nDig, si_nAna;
static Conj si_conj[64]; static int si_nConj;
static LigD *si_ligD; static int si_nLigD;
static LigA *si_ligA; static int si_nLigA;
static int si_ativo;               // 1 = mapa carregado: o Niw Input responde pelo Steam Input
static int si_conjAtivo[MAX_PADS]; // conjunto ativo de cada controle
static unsigned char si_camadas[MAX_PADS][8]; // camadas ativas (bits por índice de conjunto)
static volatile LONG si_usado;

static int achaNome(char (*lista)[64], int n, const char *nome) { for (int i = 0; i < n; i++) if (strcmp(lista[i], nome) == 0) return i; return -1; }
static int addNome(char (*lista)[64], int *n, const char *nome) { int i = achaNome(lista, *n, nome); if (i >= 0) return i; if (*n >= SI_MAX) return -1; lstrcpynA(lista[*n], nome, 64); return (*n)++; }
static int achaConj(const char *nome) { for (int i = 0; i < si_nConj; i++) if (strcmp(si_conj[i].nome, nome) == 0) return i; return -1; }
static int addConj(const char *nome, int camada) { int i = achaConj(nome); if (i >= 0) return i; if (si_nConj >= 64) return -1; lstrcpynA(si_conj[si_nConj].nome, nome, 64); si_conj[si_nConj].camada = camada; return si_nConj++; }
#define BIT_SET(a, i) ((a)[(i) >> 3] |= (unsigned char)(1 << ((i) & 7)))
#define BIT_GET(a, i) (((a)[(i) >> 3] >> ((i) & 7)) & 1)

static void leAcoes(No *bloco, int camada) {
    if (!bloco) return;
    for (int i = 0; i < bloco->n; i++) {
        No *s = &bloco->f[i];
        int c = addConj(s->k, camada);
        if (c < 0) continue;
        for (int j = 0; j < s->n; j++) {
            No *tipo = &s->f[j];
            if (!tipo->f) continue;
            int digital = _stricmp(tipo->k, "Button") == 0;
            int analog = _stricmp(tipo->k, "StickPadGyro") == 0 || _stricmp(tipo->k, "AnalogTrigger") == 0;
            for (int k = 0; k < tipo->n; k++) {
                if (digital) { int a = addNome(si_dig, &si_nDig, tipo->f[k].k); if (a >= 0) BIT_SET(si_conj[c].dig, a); }
                if (analog) { int a = addNome(si_ana, &si_nAna, tipo->f[k].k); if (a >= 0) BIT_SET(si_conj[c].ana, a); }
            }
        }
    }
}

static int modoAnalogico(const char *m) {
    if (!_stricmp(m, "joystick_move")) return 6;
    if (!_stricmp(m, "joystick_mouse")) return 7;
    if (!_stricmp(m, "joystick_camera")) return 8;
    if (!_stricmp(m, "trigger")) return 10;
    if (!_stricmp(m, "dpad")) return 1;
    if (!_stricmp(m, "absolute_mouse")) return 4;
    return 6;
}

static void siCarrega(const WCHAR *caminho) {
    HANDLE f = CreateFileW(caminho, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (f == INVALID_HANDLE_VALUE) { logf_("mapa do Steam Input não encontrado: %ls", caminho); return; }
    DWORD tam = GetFileSize(f, NULL), lido = 0;
    char *txt = (char *)HeapAlloc(GetProcessHeap(), 0, tam + 1);
    ReadFile(f, txt, tam, &lido, NULL); txt[lido] = 0; CloseHandle(f);
    No raiz; memset(&raiz, 0, sizeof raiz);
    char *p = txt; vdfLe(&p, &raiz);
    No *cm = filho(&raiz, "controller_mappings");
    if (!cm) { logf_("mapa do Steam Input inválido: %ls", caminho); return; }
    leAcoes(filho(cm, "actions"), 0);
    leAcoes(filho(cm, "action_layers"), 1);
    si_ligD = (LigD *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(LigD) * 1024);
    si_ligA = (LigA *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(LigA) * 256);
    for (int i = 0; i < cm->n; i++) {
        No *pr = &cm->f[i];
        if (_stricmp(pr->k, "preset")) continue;
        int c = achaConj(valor(pr, "name"));
        if (c < 0) continue;
        No *gsb = filho(pr, "group_source_bindings");
        if (!gsb) continue;
        for (int j = 0; j < gsb->n; j++) {
            char fonte[64]; const char *v = gsb->f[j].v ? gsb->f[j].v : "";
            if (!strstr(v, " active") || strstr(v, "inactive") || strstr(v, "modeshift")) continue;
            lstrcpynA(fonte, v, 64); char *sp = strchr(fonte, ' '); if (sp) *sp = 0;
            // acha o grupo pelo id
            No *g = NULL;
            for (int k = 0; k < cm->n; k++) if (!_stricmp(cm->f[k].k, "group") && !strcmp(valor(&cm->f[k], "id"), gsb->f[j].k)) { g = &cm->f[k]; break; }
            if (!g) continue;
            const char *modo = valor(g, "mode");
            No *ins = filho(g, "inputs");
            for (int a = 0; ins && a < ins->n; a++) {
                No *ativs = filho(&ins->f[a], "activators");
                for (int b = 0; ativs && b < ativs->n; b++) {
                    No *lig = filho(&ativs->f[b], "bindings");
                    for (int d = 0; lig && d < lig->n; d++) {
                        const char *bv = lig->f[d].v;
                        if (!bv || strncmp(bv, "game_action ", 12) != 0) continue;
                        char conj[64], acao[64];
                        if (sscanf_s(bv + 12, "%63s %63[^,]", conj, (unsigned)sizeof conj, acao, (unsigned)sizeof acao) != 2) continue;
                        int ia = achaNome(si_dig, si_nDig, acao);
                        if (ia < 0 || si_nLigD >= 1024) continue;
                        LigD *l = &si_ligD[si_nLigD++];
                        l->conj = c; l->acao = ia;
                        lstrcpynA(l->fonte, fonte, 24); lstrcpynA(l->entrada, ins->f[a].k, 24); lstrcpynA(l->modo, modo, 24);
                    }
                }
            }
            No *ga = filho(g, "gameactions");
            for (int a = 0; ga && a < ga->n; a++) {
                int ia = achaNome(si_ana, si_nAna, ga->f[a].v ? ga->f[a].v : "");
                int ic = achaConj(ga->f[a].k);
                if (ia < 0 || si_nLigA >= 256) continue;
                LigA *l = &si_ligA[si_nLigA++];
                l->conj = ic >= 0 ? ic : c; l->acao = ia; l->modo = modoAnalogico(modo);
                lstrcpynA(l->fonte, fonte, 24);
            }
        }
    }
    si_ativo = si_nConj > 0 && (si_nLigD > 0 || si_nLigA > 0);
    logf_("mapa do Steam Input carregado: %d conjuntos, %d ações digitais, %d analógicas, %d ligações (%ls)", si_nConj, si_nDig, si_nAna, si_nLigD + si_nLigA, caminho);
}

// ---------------------------------------------------------------- estado físico -> ações
static int padDoHandle(u64 h) {
    if ((h >> 32) != 0x4E495700u) return -1; // "NIW\0"
    int i = (int)(h & 0xFF);
    return (i >= 0 && i < MAX_PADS && g_pads[i].usado) ? i : -1;
}
static u64 handleDoPad(int i) { return ((u64)0x4E495700u << 32) | (u64)i; }

static float eixoF(SHORT v) { float f = v / 32767.0f; return f > 1 ? 1 : f < -1 ? -1 : f; }

static int fisico(const Pad *pd, const char *fonte, const char *ent, const char *modo) {
    const NIW_GAMEPAD *g = &pd->pad;
    WORD b = g->wButtons;
    if (!_stricmp(fonte, "button_diamond")) {
        if (!_stricmp(ent, "button_a")) return (b & BTN_A) != 0;
        if (!_stricmp(ent, "button_b")) return (b & BTN_B) != 0;
        if (!_stricmp(ent, "button_x")) return (b & BTN_X) != 0;
        if (!_stricmp(ent, "button_y")) return (b & BTN_Y) != 0;
        return 0;
    }
    if (!_stricmp(fonte, "dpad")) {
        if (!_stricmp(ent, "dpad_north") || !_stricmp(ent, "button_y")) return (b & BTN_DPAD_UP) != 0;
        if (!_stricmp(ent, "dpad_south") || !_stricmp(ent, "button_a")) return (b & BTN_DPAD_DOWN) != 0;
        if (!_stricmp(ent, "dpad_east") || !_stricmp(ent, "button_b")) return (b & BTN_DPAD_RIGHT) != 0;
        if (!_stricmp(ent, "dpad_west") || !_stricmp(ent, "button_x")) return (b & BTN_DPAD_LEFT) != 0;
        return 0;
    }
    int esq = !_stricmp(fonte, "joystick") || !_stricmp(fonte, "left_joystick");
    if (esq || !_stricmp(fonte, "right_joystick")) {
        if (!_stricmp(ent, "click")) return (b & (esq ? BTN_LTHUMB : BTN_RTHUMB)) != 0;
        float x = eixoF(esq ? g->sThumbLX : g->sThumbRX), y = eixoF(esq ? g->sThumbLY : g->sThumbRY);
        (void)modo;
        if (!_stricmp(ent, "dpad_north")) return y > 0.5f;
        if (!_stricmp(ent, "dpad_south")) return y < -0.5f;
        if (!_stricmp(ent, "dpad_east")) return x > 0.5f;
        if (!_stricmp(ent, "dpad_west")) return x < -0.5f;
        return 0;
    }
    if (!_stricmp(fonte, "left_trigger") || !_stricmp(fonte, "right_trigger")) {
        BYTE t = !_stricmp(fonte, "left_trigger") ? g->bLeftTrigger : g->bRightTrigger;
        return !_stricmp(ent, "click") ? t >= 230 : t >= 30;
    }
    if (!_stricmp(fonte, "switch")) {
        if (!_stricmp(ent, "button_escape")) return (b & BTN_START) != 0;
        if (!_stricmp(ent, "button_menu")) return (pd->bruto2 & 0x10) != 0; // Create / Share
        if (!_stricmp(ent, "left_bumper")) return (b & BTN_LB) != 0;
        if (!_stricmp(ent, "right_bumper")) return (b & BTN_RB) != 0;
        return 0;
    }
    if (!_stricmp(fonte, "left_trackpad") || !_stricmp(fonte, "right_trackpad") || !_stricmp(fonte, "center_trackpad"))
        return !_stricmp(ent, "click") && (pd->bruto3 & 0x02);
    return 0;
}

static int conjAtivoEm(int pad, int c) { return si_conjAtivo[pad] == c || (c < 64 && BIT_GET(si_camadas[pad], c)); }

static void digital(int pad, int acao, BYTE *estado, BYTE *ativo) {
    *estado = 0; *ativo = 0;
    if (pad < 0 || acao < 0 || acao >= si_nDig) return;
    for (int c = 0; c < si_nConj; c++) if (conjAtivoEm(pad, c) && BIT_GET(si_conj[c].dig, acao)) *ativo = 1;
    EnterCriticalSection(&g_cs);
    Pad cp = g_pads[pad];
    LeaveCriticalSection(&g_cs);
    for (int i = 0; i < si_nLigD; i++) {
        LigD *l = &si_ligD[i];
        if (l->acao == acao && conjAtivoEm(pad, l->conj) && fisico(&cp, l->fonte, l->entrada, l->modo)) { *estado = 1; *ativo = 1; break; }
    }
}

static float zonaMorta(float v, float m) { float a = v < 0 ? -v : v; if (a < m) return 0; float r = (a - m) / (1 - m); return v < 0 ? -r : r; }

static void analogico(int pad, int acao, int *modo, float *x, float *y, BYTE *ativo) {
    *modo = 0; *x = *y = 0; *ativo = 0;
    if (pad < 0 || acao < 0 || acao >= si_nAna) return;
    for (int c = 0; c < si_nConj; c++) if (conjAtivoEm(pad, c) && BIT_GET(si_conj[c].ana, acao)) *ativo = 1;
    EnterCriticalSection(&g_cs);
    NIW_GAMEPAD g = g_pads[pad].pad;
    LeaveCriticalSection(&g_cs);
    for (int i = 0; i < si_nLigA; i++) {
        LigA *l = &si_ligA[i];
        if (l->acao != acao || !conjAtivoEm(pad, l->conj)) continue;
        *modo = l->modo; *ativo = 1;
        if (!_stricmp(l->fonte, "joystick") || !_stricmp(l->fonte, "left_joystick")) { *x = zonaMorta(eixoF(g.sThumbLX), 0.12f); *y = zonaMorta(eixoF(g.sThumbLY), 0.12f); }
        else if (!_stricmp(l->fonte, "right_joystick")) { *x = zonaMorta(eixoF(g.sThumbRX), 0.12f); *y = zonaMorta(eixoF(g.sThumbRY), 0.12f); }
        else if (!_stricmp(l->fonte, "left_trigger")) *x = g.bLeftTrigger / 255.0f;
        else if (!_stricmp(l->fonte, "right_trigger")) *x = g.bRightTrigger / 255.0f;
        if (*x != 0 || *y != 0) break;
    }
}

// códigos de botão da Steam (EInputActionOrigin) para mostrar os ícones certos
static int origem(int ps5, const char *fonte, const char *ent) {
    struct { const char *f, *e; int p5, p4; } t[] = {
        {"button_diamond", "button_a", 258, 50}, {"button_diamond", "button_b", 259, 51}, {"button_diamond", "button_y", 260, 52}, {"button_diamond", "button_x", 261, 53},
        {"switch", "left_bumper", 262, 54}, {"switch", "right_bumper", 263, 55}, {"switch", "button_escape", 264, 56}, {"switch", "button_menu", 265, 57},
        {"left_trigger", "click", 289, 80}, {"right_trigger", "click", 291, 82}, {"left_trigger", "", 288, 79}, {"right_trigger", "", 290, 81},
        {"joystick", "click", 293, 84}, {"right_joystick", "click", 299, 90}, {"joystick", "", 292, 83}, {"right_joystick", "", 298, 89},
        {"dpad", "dpad_north", 304, 95}, {"dpad", "dpad_south", 305, 96}, {"dpad", "dpad_west", 306, 97}, {"dpad", "dpad_east", 307, 98},
        {"left_trackpad", "click", 269, 60}, {"right_trackpad", "click", 276, 67}, {"center_trackpad", "click", 283, 74},
    };
    for (int i = 0; i < (int)(sizeof t / sizeof t[0]); i++)
        if (!_stricmp(t[i].f, fonte) && !_stricmp(t[i].e, ent)) return ps5 ? t[i].p5 : t[i].p4;
    return 0;
}

// ---------------------------------------------------------------- as funções do Steam Input (forma de método: this primeiro)
#pragma pack(push, 1)
typedef struct { BYTE bState, bActive; } SiDigital;
typedef struct { int eMode; float x, y; BYTE bActive; } SiAnalog;
typedef struct { float qx, qy, qz, qw, ax, ay, az, vx, vy, vz; } SiMotion;
#pragma pack(pop)

static void usou(void) { if (InterlockedExchange(&si_usado, 1) == 0) logf_("o jogo usa o sistema de ações da Steam: o Niw Input respondeu no lugar dela"); }
static void siInicia(void) { inicia(); usou(); }

static u64 si_Init(void *s, BOOL b) { (void)s; (void)b; siInicia(); return 1; }
static u64 si_Verdade(void *s) { (void)s; siInicia(); return 1; }
static u64 si_Zero(void *s) { (void)s; return 0; }
static void si_Nada(void *s) { (void)s; }
static int si_GetConnectedControllers(void *s, u64 *out) {
    (void)s; siInicia();
    int n = 0;
    EnterCriticalSection(&g_cs);
    for (int i = 0; i < MAX_PADS; i++) if (g_pads[i].usado) { if (out) out[n] = handleDoPad(i); n++; }
    LeaveCriticalSection(&g_cs);
    return n;
}
static u64 si_GetActionSetHandle(void *s, const char *n) { (void)s; siInicia(); int c = n ? achaConj(n) : -1; return c < 0 ? 0 : (u64)(c + 1); }
static void si_ActivateActionSet(void *s, u64 h, u64 set) {
    (void)s;
    if (set == 0 || set > (u64)si_nConj) return;
    for (int i = 0; i < MAX_PADS; i++) if (h == ~0ull || padDoHandle(h) == i) si_conjAtivo[i] = (int)set - 1;
}
static u64 si_GetCurrentActionSet(void *s, u64 h) { (void)s; int p = padDoHandle(h); return p < 0 ? 0 : (u64)(si_conjAtivo[p] + 1); }
static void si_ActivateLayer(void *s, u64 h, u64 l) { (void)s; if (!l || l > (u64)si_nConj) return; for (int i = 0; i < MAX_PADS; i++) if (h == ~0ull || padDoHandle(h) == i) BIT_SET(si_camadas[i], (int)l - 1); }
static void si_DeactivateLayer(void *s, u64 h, u64 l) { (void)s; if (!l || l > (u64)si_nConj) return; for (int i = 0; i < MAX_PADS; i++) if (h == ~0ull || padDoHandle(h) == i) si_camadas[i][((int)l - 1) >> 3] &= (unsigned char)~(1 << (((int)l - 1) & 7)); }
static void si_DeactivateAllLayers(void *s, u64 h) { (void)s; for (int i = 0; i < MAX_PADS; i++) if (h == ~0ull || padDoHandle(h) == i) memset(si_camadas[i], 0, sizeof si_camadas[i]); }
static int si_GetActiveLayers(void *s, u64 h, u64 *out) { (void)s; int p = padDoHandle(h), n = 0; if (p < 0) return 0; for (int c = 0; c < si_nConj && c < 64; c++) if (BIT_GET(si_camadas[p], c)) { if (out) out[n] = (u64)(c + 1); n++; } return n; }
static u64 si_GetDigitalActionHandle(void *s, const char *n) { (void)s; siInicia(); int a = n ? achaNome(si_dig, si_nDig, n) : -1; return a < 0 ? 0 : (u64)(a + 1); }
static u64 si_GetAnalogActionHandle(void *s, const char *n) { (void)s; siInicia(); int a = n ? achaNome(si_ana, si_nAna, n) : -1; return a < 0 ? 0 : (u64)(a + 1); }
// métodos que devolvem estrutura: na tabela de funções (MSVC), o endereço do retorno vem logo depois do this
static SiDigital *si_GetDigitalActionData_m(void *s, SiDigital *r, u64 h, u64 a) { (void)s; digital(padDoHandle(h), (int)a - 1, &r->bState, &r->bActive); return r; }
static SiAnalog *si_GetAnalogActionData_m(void *s, SiAnalog *r, u64 h, u64 a) { (void)s; analogico(padDoHandle(h), (int)a - 1, &r->eMode, &r->x, &r->y, &r->bActive); return r; }
static SiMotion *si_GetMotionData_m(void *s, SiMotion *r, u64 h) { (void)s; (void)h; memset(r, 0, sizeof *r); r->qw = 1; return r; }
// forma "plana" (função C): o digital (2 bytes) volta no registrador; os outros, pelo ponteiro escondido antes do this
static WORD si_GetDigitalActionData_f(void *s, u64 h, u64 a) { SiDigital r; si_GetDigitalActionData_m(s, &r, h, a); return (WORD)(r.bState | (r.bActive << 8)); }
static SiAnalog *si_GetAnalogActionData_f(SiAnalog *r, void *s, u64 h, u64 a) { return si_GetAnalogActionData_m(s, r, h, a); }
static SiMotion *si_GetMotionData_f(SiMotion *r, void *s, u64 h) { return si_GetMotionData_m(s, r, h); }

static int origensDe(u64 h, u64 set, u64 acao, int *out, int digitalAcao) {
    int p = padDoHandle(h); if (p < 0) p = 0;
    int ps5 = g_pads[p].tipo == TIPO_DUALSENSE, n = 0;
    int c = (int)set - 1;
    if (digitalAcao) { for (int i = 0; i < si_nLigD && n < 8; i++) if (si_ligD[i].acao == (int)acao - 1 && (si_ligD[i].conj == c || c < 0)) { int o = origem(ps5, si_ligD[i].fonte, si_ligD[i].entrada); if (o && out) out[n++] = o; } }
    else { for (int i = 0; i < si_nLigA && n < 8; i++) if (si_ligA[i].acao == (int)acao - 1 && (si_ligA[i].conj == c || c < 0)) { int o = origem(ps5, si_ligA[i].fonte, ""); if (o && out) out[n++] = o; } }
    return n;
}
static int si_GetDigitalActionOrigins(void *s, u64 h, u64 set, u64 a, int *out) { (void)s; return origensDe(h, set, a, out, 1); }
static int si_GetAnalogActionOrigins(void *s, u64 h, u64 set, u64 a, int *out) { (void)s; return origensDe(h, set, a, out, 0); }
static const char *si_StringVazia(void *s) { (void)s; return ""; }
static const char *si_NomeDigital(void *s, u64 a) { (void)s; return (a && a <= (u64)si_nDig) ? si_dig[a - 1] : ""; }
static const char *si_NomeAnalogico(void *s, u64 a) { (void)s; return (a && a <= (u64)si_nAna) ? si_ana[a - 1] : ""; }
static const char *si_StringForActionOrigin(void *s, int o) {
    (void)s;
    switch (o) { case 258: case 50: return "Cross"; case 259: case 51: return "Circle"; case 260: case 52: return "Triangle"; case 261: case 53: return "Square";
                 case 262: case 54: return "L1"; case 263: case 55: return "R1"; case 264: case 56: return "Options"; case 265: case 57: return "Create";
                 case 288: case 289: case 79: case 80: return "L2"; case 290: case 291: case 81: case 82: return "R2"; }
    return "";
}
static void si_TriggerVibration(void *s, u64 h, WORD l, WORD r) { (void)s; int p = padDoHandle(h); if (p >= 0) { g_pads[p].vib.wLeftMotorSpeed = l; g_pads[p].vib.wRightMotorSpeed = r; } }
static void si_TriggerVibrationExt(void *s, u64 h, WORD l, WORD r, WORD lt, WORD rt) { (void)lt; (void)rt; si_TriggerVibration(s, h, l, r); }
static int si_GetInputTypeForHandle(void *s, u64 h) { (void)s; int p = padDoHandle(h); if (p < 0) return 0; return g_pads[p].tipo == TIPO_DUALSENSE ? 13 : 5; }
static u64 si_GetControllerForGamepadIndex(void *s, int i) { (void)s; int k = 0; for (int p = 0; p < MAX_PADS; p++) if (g_pads[p].usado) { if (k == i) return handleDoPad(p); k++; } return 0; }
static int si_GetGamepadIndexForController(void *s, u64 h) { (void)s; int p = padDoHandle(h), k = 0; if (p < 0) return -1; for (int i = 0; i < p; i++) if (g_pads[i].usado) k++; return k; }
static int si_OrigemIgual(void *s, u64 h, int o) { (void)s; (void)h; return o; }
static int si_Translate(void *s, int tipo, int o) { (void)s; (void)tipo; return o; }
static BOOL si_GetDeviceBindingRevision(void *s, u64 h, int *a, int *b) { (void)s; (void)h; if (a) *a = 0; if (b) *b = 0; return FALSE; }

// nome do método -> implementação (método e plana); as que não estão aqui ficam com um "não faz nada"
typedef struct { const char *nome; void *metodo, *plana; } SiFn;
static const SiFn si_fns[] = {
    {"Init", si_Init, si_Init}, {"Shutdown", si_Verdade, si_Verdade}, {"SetInputActionManifestFilePath", si_Verdade, si_Verdade},
    {"RunFrame", si_Nada, si_Nada}, {"BWaitForData", si_Verdade, si_Verdade}, {"BNewDataAvailable", si_Verdade, si_Verdade},
    {"GetConnectedControllers", si_GetConnectedControllers, si_GetConnectedControllers},
    {"EnableDeviceCallbacks", si_Nada, si_Nada}, {"EnableActionEventCallbacks", si_Nada, si_Nada},
    {"GetActionSetHandle", si_GetActionSetHandle, si_GetActionSetHandle}, {"ActivateActionSet", si_ActivateActionSet, si_ActivateActionSet},
    {"GetCurrentActionSet", si_GetCurrentActionSet, si_GetCurrentActionSet}, {"ActivateActionSetLayer", si_ActivateLayer, si_ActivateLayer},
    {"DeactivateActionSetLayer", si_DeactivateLayer, si_DeactivateLayer}, {"DeactivateAllActionSetLayers", si_DeactivateAllLayers, si_DeactivateAllLayers},
    {"GetActiveActionSetLayers", si_GetActiveLayers, si_GetActiveLayers},
    {"GetDigitalActionHandle", si_GetDigitalActionHandle, si_GetDigitalActionHandle},
    {"GetDigitalActionData", si_GetDigitalActionData_m, si_GetDigitalActionData_f},
    {"GetDigitalActionOrigins", si_GetDigitalActionOrigins, si_GetDigitalActionOrigins},
    {"GetStringForDigitalActionName", si_NomeDigital, si_NomeDigital},
    {"GetAnalogActionHandle", si_GetAnalogActionHandle, si_GetAnalogActionHandle},
    {"GetAnalogActionData", si_GetAnalogActionData_m, si_GetAnalogActionData_f},
    {"GetAnalogActionOrigins", si_GetAnalogActionOrigins, si_GetAnalogActionOrigins},
    {"GetGlyphPNGForActionOrigin", si_StringVazia, si_StringVazia}, {"GetGlyphSVGForActionOrigin", si_StringVazia, si_StringVazia},
    {"GetGlyphForActionOrigin_Legacy", si_StringVazia, si_StringVazia}, {"GetGlyphForActionOrigin", si_StringVazia, si_StringVazia},
    {"GetStringForActionOrigin", si_StringForActionOrigin, si_StringForActionOrigin},
    {"GetStringForAnalogActionName", si_NomeAnalogico, si_NomeAnalogico},
    {"StopAnalogActionMomentum", si_Nada, si_Nada}, {"GetMotionData", si_GetMotionData_m, si_GetMotionData_f},
    {"TriggerVibration", si_TriggerVibration, si_TriggerVibration}, {"TriggerVibrationExtended", si_TriggerVibrationExt, si_TriggerVibrationExt},
    {"TriggerSimpleHapticEvent", si_Nada, si_Nada}, {"SetLEDColor", si_Nada, si_Nada},
    {"Legacy_TriggerHapticPulse", si_Nada, si_Nada}, {"Legacy_TriggerRepeatedHapticPulse", si_Nada, si_Nada},
    {"TriggerHapticPulse", si_Nada, si_Nada}, {"TriggerRepeatedHapticPulse", si_Nada, si_Nada},
    {"ShowBindingPanel", si_Zero, si_Zero}, {"ShowDigitalActionOrigins", si_Zero, si_Zero}, {"ShowAnalogActionOrigins", si_Zero, si_Zero},
    {"GetInputTypeForHandle", si_GetInputTypeForHandle, si_GetInputTypeForHandle},
    {"GetControllerForGamepadIndex", si_GetControllerForGamepadIndex, si_GetControllerForGamepadIndex},
    {"GetGamepadIndexForController", si_GetGamepadIndexForController, si_GetGamepadIndexForController},
    {"GetStringForXboxOrigin", si_StringVazia, si_StringVazia}, {"GetGlyphForXboxOrigin", si_StringVazia, si_StringVazia},
    {"GetActionOriginFromXboxOrigin", si_OrigemIgual, si_OrigemIgual}, {"TranslateActionOrigin", si_Translate, si_Translate},
    {"GetDeviceBindingRevision", si_GetDeviceBindingRevision, si_GetDeviceBindingRevision},
    {"GetRemotePlaySessionID", si_Zero, si_Zero}, {"GetSessionInputConfigurationSettings", si_Zero, si_Zero},
    {"SetDualSenseTriggerEffect", si_Nada, si_Nada},
};
static const SiFn *siAcha(const char *metodo) { for (int i = 0; i < (int)(sizeof si_fns / sizeof si_fns[0]); i++) if (!strcmp(si_fns[i].nome, metodo)) return &si_fns[i]; return NULL; }
static u64 si_Stub(void) { return 0; }

// ---------------------------------------------------------------- objeto com tabela de funções montada a partir da steam_api64.dll do jogo
#define SI_SLOTS 160
typedef struct { void **vtbl; } SiObj;
static void *si_tabInput[SI_SLOTS], *si_tabCtrl[SI_SLOTS];
static SiObj si_objInput = {si_tabInput}, si_objCtrl = {si_tabCtrl};
static int si_tabProntaInput, si_tabProntaCtrl;

// posição na tabela: procura o "call/jmp [reg+desloc]" no começo da função plana exportada
static int slotDe(const BYTE *f) {
    for (int i = 0; i < 64; i++) {
        if (f[i] == 0xC3 || f[i] == 0xCC) return -1;
        if (f[i] != 0xFF) continue;
        BYTE m = f[i + 1], mod = m >> 6, reg = (m >> 3) & 7, rm = m & 7;
        if ((reg != 2 && reg != 4) || rm == 4 || rm == 5) continue;
        if (mod == 0) return 0;
        if (mod == 1) return (int)(signed char)f[i + 2];
        if (mod == 2) return *(const int *)(f + i + 2);
    }
    return -1;
}

static void montaTabela(void **tab, const char *prefixo) {
    for (int i = 0; i < SI_SLOTS; i++) tab[i] = (void *)si_Stub;
    HMODULE m = GetModuleHandleW(L"steam_api64.dll");
    if (!m) { logf_("steam_api64.dll não carregada: tabela do Steam Input não montada"); return; }
    BYTE *base = (BYTE *)m;
    IMAGE_NT_HEADERS *nt = (IMAGE_NT_HEADERS *)(base + ((IMAGE_DOS_HEADER *)base)->e_lfanew);
    IMAGE_DATA_DIRECTORY d = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT];
    IMAGE_EXPORT_DIRECTORY *ex = (IMAGE_EXPORT_DIRECTORY *)(base + d.VirtualAddress);
    DWORD *nomes = (DWORD *)(base + ex->AddressOfNames), *fns = (DWORD *)(base + ex->AddressOfFunctions);
    WORD *ords = (WORD *)(base + ex->AddressOfNameOrdinals);
    size_t lp = strlen(prefixo);
    int achados = 0, nossos = 0;
    for (DWORD i = 0; i < ex->NumberOfNames; i++) {
        const char *n = (const char *)(base + nomes[i]);
        if (strncmp(n, prefixo, lp) != 0) continue;
        int off = slotDe(base + fns[ords[i]]);
        if (off < 0 || off % 8 || off / 8 >= SI_SLOTS) continue;
        achados++;
        const SiFn *fn = siAcha(n + lp);
        if (fn) { tab[off / 8] = fn->metodo; nossos++; }
    }
    logf_("tabela %s montada: %d funções na steam_api64.dll, %d respondidas pelo Niw Input", prefixo, achados, nossos);
}

static void *siObjeto(const char *versao) {
    if (!si_ativo || !versao) return NULL;
    if (!strncmp(versao, "SteamInput", 10)) { if (!si_tabProntaInput) { montaTabela(si_tabInput, "SteamAPI_ISteamInput_"); si_tabProntaInput = 1; } logf_("o jogo pediu a interface %s", versao); return &si_objInput; }
    if (!strncmp(versao, "SteamController", 15)) { if (!si_tabProntaCtrl) { montaTabela(si_tabCtrl, "SteamAPI_ISteamController_"); si_tabProntaCtrl = 1; } logf_("o jogo pediu a interface %s", versao); return &si_objCtrl; }
    return NULL;
}

// troca de funções importadas/consultadas: devolve a nossa versão para os nomes do Steam Input
static void *siTroca(const char *nome) {
    if (!si_ativo || !nome) return NULL;
    if (!strncmp(nome, "SteamAPI_ISteamInput_", 21)) { const SiFn *f = siAcha(nome + 21); return f ? f->plana : NULL; }
    if (!strncmp(nome, "SteamAPI_ISteamController_", 26)) { const SiFn *f = siAcha(nome + 26); return f ? f->plana : NULL; }
    return NULL;
}
static void *siAcessor(const char *nome) {
    if (!si_ativo || !nome) return NULL;
    if (!strncmp(nome, "SteamAPI_SteamInput_v", 21) || !strcmp(nome, "SteamAPI_SteamInput")) return (void *)1;
    if (!strncmp(nome, "SteamAPI_SteamController_v", 26) || !strcmp(nome, "SteamAPI_SteamController")) return (void *)2;
    return NULL;
}
static void *si_AcessorInput(void) { return siObjeto("SteamInput"); }
static void *si_AcessorCtrl(void) { return siObjeto("SteamController"); }

typedef void *(__cdecl *PFindOrCreate)(int, const char *);
static PFindOrCreate o_FindOrCreate;
static void *__cdecl n_FindOrCreate(int usuario, const char *versao) {
    void *nosso = siObjeto(versao);
    if (nosso) return nosso;
    return o_FindOrCreate ? o_FindOrCreate(usuario, versao) : NULL;
}

static void siLiga(void) {
    WCHAR cam[MAX_PATH];
    if (sizeof(void *) != 8 || !GetEnvironmentVariableW(L"NIWINPUT_SIAPI", cam, MAX_PATH) || !cam[0]) return;
    siCarrega(cam);
}
