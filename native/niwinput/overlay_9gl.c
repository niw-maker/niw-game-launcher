// Niw Input — overlay nos jogos DirectX 9 e OpenGL (o contador é o mesmo do overlay.c).
//   - DirectX 9: troca o Present (17) na vtable do dispositivo; desenha com o pipeline fixo e devolve o
//     estado do jogo com um "state block".
//   - OpenGL: troca SwapBuffers/wglSwapBuffers nas importações dos módulos do jogo; desenha com o pipeline
//     antigo (só contextos de compatibilidade; no perfil "core" só conta os quadros).
// Incluído por overlay.c.
#include <d3d9.h>
#include <GL/gl.h>

// ---------------------------------------------------------------- DirectX 9
typedef IDirect3D9 *(WINAPI *PDirect3DCreate9)(UINT);
typedef HRESULT(STDMETHODCALLTYPE *PPresent9)(IDirect3DDevice9 *, const RECT *, const RECT *, HWND, const RGNDATA *);

static IDirect3DDevice9 *g_dev9;
static IDirect3DTexture9 *g_tex9;
typedef struct { float x, y, z, rhw; DWORD cor; float u, v; } Vertice9;

static void foto9(IDirect3DDevice9 *dev, IDirect3DSurface9 *bb, const D3DSURFACE_DESC *sd) {
    if (sd->Format != D3DFMT_X8R8G8B8 && sd->Format != D3DFMT_A8R8G8B8) { logf_("overlay: foto não feita (formato %d)", sd->Format); return; }
    IDirect3DSurface9 *s = NULL;
    if (FAILED(IDirect3DDevice9_CreateOffscreenPlainSurface(dev, sd->Width, sd->Height, sd->Format, D3DPOOL_SYSTEMMEM, &s, NULL))) return;
    D3DLOCKED_RECT lr;
    if (SUCCEEDED(IDirect3DDevice9_GetRenderTargetData(dev, bb, s)) && SUCCEEDED(IDirect3DSurface9_LockRect(s, &lr, NULL, D3DLOCK_READONLY))) {
        gravaBmp((const BYTE *)lr.pBits, sd->Width, sd->Height, lr.Pitch, 0, 0);
        IDirect3DSurface9_UnlockRect(s);
    }
    SOLTA(s);
}

static void desenha9(IDirect3DDevice9 *dev) {
    if (g_dev9 != dev) {
        SOLTA(g_tex9);
        g_dev9 = dev;
        BYTE *atlas = pegaAtlas();
        // a textura "managed" sobrevive ao Reset do dispositivo; no Direct3D 9Ex ela não existe (fica sem desenho)
        if (!atlas || FAILED(IDirect3DDevice9_CreateTexture(dev, ATLAS_W, ATLAS_H, 1, 0, D3DFMT_A8R8G8B8, D3DPOOL_MANAGED, &g_tex9, NULL))) {
            logf_("overlay: não consegui preparar o desenho no Direct3D 9"); g_falhas = 99; return;
        }
        D3DLOCKED_RECT lr;
        if (SUCCEEDED(IDirect3DTexture9_LockRect(g_tex9, 0, &lr, NULL, 0))) {
            for (int y = 0; y < ATLAS_H; y++) memcpy((BYTE *)lr.pBits + y * lr.Pitch, atlas + y * ATLAS_W * 4, ATLAS_W * 4); // letras brancas: RGBA = BGRA
            IDirect3DTexture9_UnlockRect(g_tex9, 0);
        }
        logf_("overlay: desenhando no Direct3D 9");
    }
    IDirect3DStateBlock9 *sb = NULL;
    if (FAILED(IDirect3DDevice9_CreateStateBlock(dev, D3DSBT_ALL, &sb))) return;
    IDirect3DSurface9 *bb = NULL, *rtVelho = NULL;
    if (FAILED(IDirect3DDevice9_GetBackBuffer(dev, 0, 0, D3DBACKBUFFER_TYPE_MONO, &bb))) { SOLTA(sb); return; }
    IDirect3DDevice9_GetRenderTarget(dev, 0, &rtVelho);
    D3DSURFACE_DESC sd; IDirect3DSurface9_GetDesc(bb, &sd);
    IDirect3DDevice9_SetRenderTarget(dev, 0, bb);
    float W = (float)sd.Width, H = (float)sd.Height;
    montaOverlay(W, H);
    static Vertice9 v[MAX_VERT];
    for (int i = 0; i < g_nv; i++) {
        Vertice *o = &g_v[i];
        v[i].x = (o->x + 1) / 2 * W - 0.5f; v[i].y = (1 - o->y) / 2 * H - 0.5f; v[i].z = 0; v[i].rhw = 1;
        v[i].cor = D3DCOLOR_COLORVALUE(o->r, o->g, o->b, o->a); v[i].u = o->u; v[i].v = o->v;
    }
    D3DVIEWPORT9 vp = { 0, 0, sd.Width, sd.Height, 0, 1 };
    IDirect3DDevice9_SetViewport(dev, &vp);
    IDirect3DDevice9_BeginScene(dev);
    IDirect3DDevice9_SetVertexShader(dev, NULL); IDirect3DDevice9_SetPixelShader(dev, NULL);
    IDirect3DDevice9_SetFVF(dev, D3DFVF_XYZRHW | D3DFVF_DIFFUSE | D3DFVF_TEX1);
    const DWORD rs[][2] = {
        { D3DRS_ZENABLE, FALSE }, { D3DRS_ALPHABLENDENABLE, TRUE }, { D3DRS_SRCBLEND, D3DBLEND_SRCALPHA }, { D3DRS_DESTBLEND, D3DBLEND_INVSRCALPHA },
        { D3DRS_BLENDOP, D3DBLENDOP_ADD }, { D3DRS_CULLMODE, D3DCULL_NONE }, { D3DRS_LIGHTING, FALSE }, { D3DRS_ALPHATESTENABLE, FALSE },
        { D3DRS_STENCILENABLE, FALSE }, { D3DRS_SCISSORTESTENABLE, FALSE }, { D3DRS_FOGENABLE, FALSE }, { D3DRS_COLORWRITEENABLE, 0xF },
        { D3DRS_SRGBWRITEENABLE, FALSE }, { D3DRS_FILLMODE, D3DFILL_SOLID }, { D3DRS_SEPARATEALPHABLENDENABLE, FALSE },
    };
    for (int i = 0; i < (int)(sizeof rs / sizeof rs[0]); i++) IDirect3DDevice9_SetRenderState(dev, rs[i][0], rs[i][1]);
    IDirect3DDevice9_SetTexture(dev, 0, (IDirect3DBaseTexture9 *)g_tex9);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_COLOROP, D3DTOP_MODULATE);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_COLORARG1, D3DTA_TEXTURE);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_COLORARG2, D3DTA_DIFFUSE);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_ALPHAOP, D3DTOP_MODULATE);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_ALPHAARG1, D3DTA_TEXTURE);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_ALPHAARG2, D3DTA_DIFFUSE);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_TEXCOORDINDEX, 0);
    IDirect3DDevice9_SetTextureStageState(dev, 0, D3DTSS_TEXTURETRANSFORMFLAGS, D3DTTFF_DISABLE);
    IDirect3DDevice9_SetTextureStageState(dev, 1, D3DTSS_COLOROP, D3DTOP_DISABLE);
    IDirect3DDevice9_SetSamplerState(dev, 0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR);
    IDirect3DDevice9_SetSamplerState(dev, 0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR);
    IDirect3DDevice9_SetSamplerState(dev, 0, D3DSAMP_MIPFILTER, D3DTEXF_NONE);
    IDirect3DDevice9_SetSamplerState(dev, 0, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP);
    IDirect3DDevice9_SetSamplerState(dev, 0, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP);
    IDirect3DDevice9_SetSamplerState(dev, 0, D3DSAMP_SRGBTEXTURE, FALSE);
    IDirect3DDevice9_DrawPrimitiveUP(dev, D3DPT_TRIANGLELIST, g_nv / 3, v, sizeof(Vertice9));
    IDirect3DDevice9_EndScene(dev);
    if (g_foto[0] && !g_fotoFeita && g_quadrosTotal > 60 && g_fps > 0) { g_fotoFeita = 1; foto9(dev, bb, &sd); }
    IDirect3DDevice9_SetRenderTarget(dev, 0, rtVelho);
    IDirect3DStateBlock9_Apply(sb);
    SOLTA(rtVelho); SOLTA(bb); SOLTA(sb);
}

static HRESULT STDMETHODCALLTYPE n_Present9(IDirect3DDevice9 *, const RECT *, const RECT *, HWND, const RGNDATA *);
typedef struct { void **vt; PPresent9 orig; } Vt9;
static Vt9 g_vt9[6];
static volatile LONG g_nVt9;
static PPresent9 g_pres9V; // o Present verdadeiro da d3d9.dll, para quando a chamada volta pelo gancho de outro programa

static PPresent9 presente9Original(IDirect3DDevice9 *dev) {
    void **vt = *(void ***)dev;
    for (LONG i = 0; i < g_nVt9; i++) if (g_vt9[i].vt == vt) return g_vt9[i].orig;
    return g_vt9[0].orig;
}

static int instala9(void **vt) {
    for (LONG i = 0; i < g_nVt9; i++) if (g_vt9[i].vt == vt) return 1;
    if (g_nVt9 >= 6 || vt[17] == (void *)n_Present9) return 0;
    g_vt9[g_nVt9].vt = vt; g_vt9[g_nVt9].orig = (PPresent9)vt[17];
    if (!g_pres9V && moduloDe(vt[17]) == GetModuleHandleW(L"d3d9.dll")) g_pres9V = (PPresent9)vt[17];
    InterlockedIncrement(&g_nVt9); // publica o original antes de trocar
    trocaNaVt(vt, 17, (void *)n_Present9);
    return 1;
}

static HRESULT STDMETHODCALLTYPE n_Present9(IDirect3DDevice9 *dev, const RECT *a, const RECT *b, HWND w, const RGNDATA *r) {
    int fora = !TlsGetValue(g_tlsDentro);
    if (fora) {
        g_ultimoGL9 = GetTickCount(); contaQuadro(); confereAtalho();
        if (overlayVisivel() && g_falhas < 3) {
            __try { desenha9(dev); }
            __except (EXCEPTION_EXECUTE_HANDLER) { g_falhas = 99; logf_("overlay: erro ao desenhar no Direct3D 9 (0x%08lX); overlay desligado neste jogo", GetExceptionCode()); }
        }
    }
    TlsSetValue(g_tlsDentro, (void *)1);
    int prim = entraGancho(V_PRES9);
    PPresent9 v = prim ? presente9Original(dev) : (PPresent9)semDesvio((void *)g_pres9V);
    HRESULT h = v ? v(dev, a, b, w, r) : D3D_OK;
    if (prim) saiGancho(V_PRES9);
    if (fora) TlsSetValue(g_tlsDentro, NULL);
    return h;
}

// No Windows atual cada dispositivo D3D9 tem a própria vtable (na memória do processo), então trocar a de
// um dispositivo de teste não adianta: o Niw Input pega o Direct3DCreate9 do jogo (importação) e, por ele,
// o CreateDevice (16), e troca o Present no dispositivo que o jogo criou.
typedef HRESULT(STDMETHODCALLTYPE *PCreateDevice9)(IDirect3D9 *, UINT, D3DDEVTYPE, HWND, DWORD, D3DPRESENT_PARAMETERS *, IDirect3DDevice9 **);
static PDirect3DCreate9 o_Direct3DCreate9;
static PCreateDevice9 o_CreateDevice9;

static HRESULT STDMETHODCALLTYPE n_CreateDevice9(IDirect3D9 *d, UINT ad, D3DDEVTYPE tipo, HWND w, DWORD fl, D3DPRESENT_PARAMETERS *pp, IDirect3DDevice9 **saida) {
    HRESULT hr = o_CreateDevice9(d, ad, tipo, w, fl, pp, saida);
    if (SUCCEEDED(hr) && saida && *saida && instala9(*(void ***)*saida)) logf_("overlay: dispositivo Direct3D 9 do jogo preparado");
    return hr;
}

static IDirect3D9 *WINAPI n_Direct3DCreate9(UINT sdk) {
    IDirect3D9 *d = o_Direct3DCreate9 ? o_Direct3DCreate9(sdk) : NULL;
    if (d) {
        void **vt = *(void ***)d;
        if (vt[16] != (void *)n_CreateDevice9) {
            if (!o_CreateDevice9) o_CreateDevice9 = (PCreateDevice9)vt[16]; // o código é o mesmo da d3d9.dll em todas as vtables
            trocaNaVt(vt, 16, (void *)n_CreateDevice9);
        }
    }
    return d;
}

// Jogo que já estava aberto: o dispositivo dele já existe e a vtable dele é uma cópia (na memória do jogo)
// da mesma tabela da d3d9.dll. Cria um dispositivo de teste, pega as funções que todas as cópias têm iguais
// (QueryInterface, AddRef, Release e Present) e procura outras cópias na memória do jogo para trocar o Present.
static int procuraDispositivos9(void) {
    HMODULE m = GetModuleHandleW(L"d3d9.dll");
    PDirect3DCreate9 cria = m ? (PDirect3DCreate9)GetProcAddress(m, "Direct3DCreate9") : NULL;
    IDirect3D9 *d = cria ? cria(D3D_SDK_VERSION) : NULL;
    if (!d) return 0;
    HWND w = janelaFalsa();
    D3DPRESENT_PARAMETERS pp; memset(&pp, 0, sizeof pp);
    pp.Windowed = TRUE; pp.SwapEffect = D3DSWAPEFFECT_DISCARD; pp.BackBufferFormat = D3DFMT_UNKNOWN; pp.hDeviceWindow = w;
    IDirect3DDevice9 *teste = NULL;
    if (FAILED(IDirect3D9_CreateDevice(d, D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, w, D3DCREATE_SOFTWARE_VERTEXPROCESSING | D3DCREATE_DISABLE_DRIVER_MANAGEMENT, &pp, &teste))) {
        SOLTA(d); DestroyWindow(w); return 0;
    }
    void **vtTeste = *(void ***)teste;
    void *qi = vtTeste[0], *ar = vtTeste[1], *rl = vtTeste[2], *pr = vtTeste[17];
    if (!g_pres9V && moduloDe(pr) == m) g_pres9V = (PPresent9)pr;
    int achados = 0;
    MEMORY_BASIC_INFORMATION mbi;
    for (BYTE *a = NULL; VirtualQuery(a, &mbi, sizeof mbi); a = (BYTE *)mbi.BaseAddress + mbi.RegionSize) {
        if (mbi.State != MEM_COMMIT || mbi.Type != MEM_PRIVATE || mbi.Protect != PAGE_READWRITE) continue;
        __try {
            void **p = (void **)mbi.BaseAddress, **fim = (void **)((BYTE *)mbi.BaseAddress + mbi.RegionSize) - 18;
            for (; p < fim; p++) {
                if (p[0] != qi || p[1] != ar || p[2] != rl || p == vtTeste) continue;
                if (p[17] != pr && p[17] != (void *)n_Present9) continue;
                if (instala9(p)) achados++;
            }
        } __except (EXCEPTION_EXECUTE_HANDLER) { /* região mudou durante a busca */ }
        if ((BYTE *)mbi.BaseAddress + mbi.RegionSize < (BYTE *)mbi.BaseAddress) break;
    }
    SOLTA(teste); SOLTA(d);
    DestroyWindow(w);
    if (achados) logf_("overlay: dispositivo Direct3D 9 do jogo encontrado (jogo já aberto)");
    return achados;
}

// ---------------------------------------------------------------- OpenGL
typedef BOOL(WINAPI *PSwapBuffers)(HDC);
static PSwapBuffers o_SwapBuffers, o_wglSwapBuffers;
typedef void(APIENTRY *PglUInt)(GLuint);
typedef void(APIENTRY *PglEnumUInt)(GLenum, GLuint);
typedef void(APIENTRY *PglUIntUInt)(GLuint, GLuint);
typedef void(APIENTRY *PglEnum)(GLenum);
static HGLRC g_glCtx;
static GLuint g_glTex;
static PglUInt gl_UseProgram, gl_BindVertexArray;
static PglEnumUInt gl_BindFramebuffer, gl_BindBuffer;
static PglUIntUInt gl_BindSampler;
static PglEnum gl_ActiveTexture;

#define GL_PROFILE_MASK_ 0x9126
#define GL_CURRENT_PROGRAM_ 0x8B8D
#define GL_DRAW_FB_ 0x8CA6
#define GL_READ_FB_ 0x8CAA
#define GL_VAO_ 0x85B5
#define GL_ACTIVE_TEX_ 0x84E0
#define GL_ARRAY_BUF_ 0x8894
#define GL_SAMPLER_ 0x8919
#define GL_TEX0_ 0x84C0
#define GL_FB_ 0x8D40
#define GL_DRAW_FB_T 0x8CA9
#define GL_READ_FB_T 0x8CA8
#define GL_BGRA_ 0x80E1
#define GL_FB_SRGB_ 0x8DB9
#define GL_CLAMP_EDGE_ 0x812F

static void desenhaGL(HDC dc) {
    HGLRC ctx = wglGetCurrentContext();
    if (!ctx) return;
    RECT r = { 0 }; HWND w = WindowFromDC(dc);
    GLint vpJogo[4]; glGetIntegerv(GL_VIEWPORT, vpJogo);
    int W = 0, H = 0;
    if (w && GetClientRect(w, &r)) { W = r.right; H = r.bottom; }
    if (W <= 0 || H <= 0) { W = vpJogo[2]; H = vpJogo[3]; } // janela minimizada: usa a área de desenho do jogo
    if (W <= 0 || H <= 0) return;
    if (g_glCtx != ctx) {
        while (glGetError() != GL_NO_ERROR) {}
        GLint perfil = 0; glGetIntegerv(GL_PROFILE_MASK_, &perfil);
        if (glGetError() == GL_NO_ERROR && (perfil & 1)) { logf_("overlay: OpenGL no perfil core (sem desenho; só conta os quadros)"); g_falhas = 99; return; }
        gl_UseProgram = (PglUInt)wglGetProcAddress("glUseProgram");
        gl_BindVertexArray = (PglUInt)wglGetProcAddress("glBindVertexArray");
        gl_BindFramebuffer = (PglEnumUInt)wglGetProcAddress("glBindFramebuffer");
        gl_BindBuffer = (PglEnumUInt)wglGetProcAddress("glBindBuffer");
        gl_BindSampler = (PglUIntUInt)wglGetProcAddress("glBindSampler");
        gl_ActiveTexture = (PglEnum)wglGetProcAddress("glActiveTexture");
        BYTE *atlas = pegaAtlas();
        if (!atlas) { g_falhas = 99; return; }
        GLint texVelha; glGetIntegerv(GL_TEXTURE_BINDING_2D, &texVelha);
        glGenTextures(1, &g_glTex);
        glBindTexture(GL_TEXTURE_2D, g_glTex);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_EDGE_);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_EDGE_);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, ATLAS_W, ATLAS_H, 0, GL_RGBA, GL_UNSIGNED_BYTE, atlas);
        glBindTexture(GL_TEXTURE_2D, (GLuint)texVelha);
        g_glCtx = ctx;
        logf_("overlay: desenhando no OpenGL");
    }
    // guarda o que o pushAttrib não guarda (coisas do OpenGL mais novo)
    GLint prog = 0, fbD = 0, fbR = 0, vao = 0, ativa = 0, buf = 0, amostra = 0, tex = 0;
    if (gl_UseProgram) glGetIntegerv(GL_CURRENT_PROGRAM_, &prog);
    if (gl_BindFramebuffer) { glGetIntegerv(GL_DRAW_FB_, &fbD); glGetIntegerv(GL_READ_FB_, &fbR); }
    if (gl_BindVertexArray) glGetIntegerv(GL_VAO_, &vao);
    if (gl_ActiveTexture) glGetIntegerv(GL_ACTIVE_TEX_, &ativa);
    if (gl_BindBuffer) glGetIntegerv(GL_ARRAY_BUF_, &buf);
    if (gl_BindSampler) glGetIntegerv(GL_SAMPLER_, &amostra);
    glPushAttrib(GL_ALL_ATTRIB_BITS);
    glPushClientAttrib(GL_CLIENT_ALL_ATTRIB_BITS);
    if (gl_ActiveTexture) gl_ActiveTexture(GL_TEX0_);
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &tex);
    glMatrixMode(GL_TEXTURE); glPushMatrix(); glLoadIdentity();
    glMatrixMode(GL_PROJECTION); glPushMatrix(); glLoadIdentity();
    glMatrixMode(GL_MODELVIEW); glPushMatrix(); glLoadIdentity();
    if (gl_UseProgram) gl_UseProgram(0);
    if (gl_BindFramebuffer) gl_BindFramebuffer(GL_FB_, 0);
    if (gl_BindVertexArray) gl_BindVertexArray(0);
    if (gl_BindBuffer) gl_BindBuffer(0x8892, 0); // GL_ARRAY_BUFFER
    if (gl_BindSampler) gl_BindSampler(0, 0);
    glDrawBuffer(GL_BACK);
    glViewport(0, 0, W, H);
    glDisable(GL_DEPTH_TEST); glDisable(GL_CULL_FACE); glDisable(GL_SCISSOR_TEST); glDisable(GL_STENCIL_TEST);
    glDisable(GL_ALPHA_TEST); glDisable(GL_LIGHTING); glDisable(GL_FOG); glDisable(GL_FB_SRGB_);
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    glPolygonMode(GL_FRONT_AND_BACK, GL_FILL);
    glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    glEnable(GL_TEXTURE_2D); glBindTexture(GL_TEXTURE_2D, g_glTex);
    glTexEnvi(GL_TEXTURE_ENV, GL_TEXTURE_ENV_MODE, GL_MODULATE);
    montaOverlay((float)W, (float)H);
    glBegin(GL_TRIANGLES);
    for (int i = 0; i < g_nv; i++) { Vertice *v = &g_v[i]; glColor4f(v->r, v->g, v->b, v->a); glTexCoord2f(v->u, v->v); glVertex2f(v->x, v->y); }
    glEnd();
    if (g_foto[0] && !g_fotoFeita && g_quadrosTotal > 60 && g_fps > 0) {
        g_fotoFeita = 1;
        BYTE *px = (BYTE *)malloc(W * H * 4);
        if (px) { glReadBuffer(GL_BACK); glPixelStorei(GL_PACK_ALIGNMENT, 4); glReadPixels(0, 0, W, H, GL_BGRA_, GL_UNSIGNED_BYTE, px); gravaBmp(px, W, H, W * 4, 1, 0); free(px); }
    }
    glBindTexture(GL_TEXTURE_2D, (GLuint)tex);
    glMatrixMode(GL_MODELVIEW); glPopMatrix();
    glMatrixMode(GL_PROJECTION); glPopMatrix();
    glMatrixMode(GL_TEXTURE); glPopMatrix();
    glPopClientAttrib();
    glPopAttrib();
    if (gl_UseProgram) gl_UseProgram((GLuint)prog);
    if (gl_BindFramebuffer) { gl_BindFramebuffer(GL_DRAW_FB_T, (GLuint)fbD); gl_BindFramebuffer(GL_READ_FB_T, (GLuint)fbR); }
    if (gl_BindVertexArray) gl_BindVertexArray((GLuint)vao);
    if (gl_BindBuffer) gl_BindBuffer(0x8892, (GLuint)buf);
    if (gl_BindSampler) gl_BindSampler(0, (GLuint)amostra);
    if (gl_ActiveTexture) gl_ActiveTexture((GLenum)ativa);
}

static void antesDoQuadroGL(HDC dc) {
    if (TlsGetValue(g_tlsDentro)) return; // SwapBuffers chama wglSwapBuffers por dentro: conta uma vez
    g_ultimoGL9 = GetTickCount(); contaQuadro(); confereAtalho();
    if (!overlayVisivel() || g_falhas >= 3) return;
    __try { desenhaGL(dc); }
    __except (EXCEPTION_EXECUTE_HANDLER) { g_falhas = 99; logf_("overlay: erro ao desenhar no OpenGL (0x%08lX); overlay desligado neste jogo", GetExceptionCode()); }
}

static BOOL WINAPI n_SwapBuffers(HDC dc) {
    antesDoQuadroGL(dc);
    int fora = !TlsGetValue(g_tlsDentro);
    TlsSetValue(g_tlsDentro, (void *)1);
    BOOL r = o_SwapBuffers ? o_SwapBuffers(dc) : FALSE;
    if (fora) TlsSetValue(g_tlsDentro, NULL);
    return r;
}

static BOOL WINAPI n_wglSwapBuffers(HDC dc) {
    antesDoQuadroGL(dc);
    int fora = !TlsGetValue(g_tlsDentro);
    TlsSetValue(g_tlsDentro, (void *)1);
    BOOL r = o_wglSwapBuffers ? o_wglSwapBuffers(dc) : FALSE;
    if (fora) TlsSetValue(g_tlsDentro, NULL);
    return r;
}

// OpenGL e Direct3D 9 entram na lista de trocas de importações do Niw Input (vale também para módulos carregados depois)
static void ligaImportacoesGraficas(void) {
    EnterCriticalSection(&g_csGanchos);
    if (g_nTrocas + 3 <= (int)(sizeof g_trocas / sizeof g_trocas[0])) {
        Troca a = { "SwapBuffers", 0, (void *)n_SwapBuffers, (void **)&o_SwapBuffers };
        Troca b = { "wglSwapBuffers", 0, (void *)n_wglSwapBuffers, (void **)&o_wglSwapBuffers };
        Troca c = { "Direct3DCreate9", 0, (void *)n_Direct3DCreate9, (void **)&o_Direct3DCreate9 };
        g_trocas[g_nTrocas++] = a; g_trocas[g_nTrocas++] = b; g_trocas[g_nTrocas++] = c;
    }
    LeaveCriticalSection(&g_csGanchos);
    trocaEmTodos();
}
