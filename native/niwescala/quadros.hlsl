// Geração de quadros do Niw Escala (compilada no build pelo fxc em várias variantes; ver build.ps1 e quadros.h).
// Cria um quadro entre dois quadros reais A (anterior) e B (atual):
//   1. pirâmide de luminância (luma0 / luma): metade da resolução, e assim por diante;
//   2. busca de movimento SIMÉTRICA, centrada no quadro do meio: custo(v) = soma de |A(p - v/2) - B(p + v/2)|
//      numa janela. Como se procura a partir do quadro do meio, a imagem criada não tem buracos (grosso / fino);
//   3. mediana 3x3 do campo de movimento depois de cada nível (mediana);
//   4. custo médio do campo na placa, para detectar troca de cena (custo);
//   5. síntese na resolução cheia (ps): mistura A e B deslocados; onde os dois não batem (oclusão, erro de
//      movimento) cai suavemente para a média simples; na troca de cena sai o próprio quadro B.
// Variantes (macros): JANELA = raio da janela de custo (1 = 3x3, 2 = 5x5); SUB = 1 liga o refino de meio pixel.
#ifndef JANELA
#define JANELA 2
#endif
#ifndef SUB
#define SUB 0
#endif

cbuffer par : register(b0) {
    int4 tam;     // x,y = tamanho do nível (ou da imagem, na síntese); z,w = tamanho do nível de cima (ou do anterior)
    float4 pa;    // x = lambda (suavidade), y = erro baixo, z = erro alto (síntese)
    float4 pb;    // x = custo médio baixo, y = custo médio alto (troca de cena)
};
SamplerState lin : register(s0);

Texture2D<float4> imgA : register(t0);     // quadro anterior (cheio)
Texture2D<float4> imgB : register(t1);     // quadro atual (cheio)
Texture2D<float4> campoPs : register(t2);  // campo de movimento do nível 0 (síntese)
Texture2D<float> custoMedio : register(t3);
Texture2D<float> LA : register(t4);        // luminância do quadro anterior neste nível
Texture2D<float> LB : register(t5);
Texture2D<float4> campoEnt : register(t6); // campo bruto (mediana e custo)
Texture2D<float4> cima : register(t7);     // campo mediano do nível de cima (busca fina)
Texture2D<float> glob : register(t8);      // vetor dominante do nível de cima (2x1: x, y)
Texture2D<float4> temporal : register(t9); // campo mediano deste nível no par anterior
RWTexture2D<float> sai1 : register(u0);
RWTexture2D<float4> sai4 : register(u0);

// ---------------------------------------------------------------- pirâmide
float luma(float3 c) { return dot(c, float3(0.299, 0.587, 0.114)); }

// nível 0: média de 2x2 pixels do jogo (amostra no centro do bloco, o filtro linear faz a média)
[numthreads(8, 8, 1)]
void luma0(uint3 id : SV_DispatchThreadID) {
    if (id.x >= (uint)tam.x || id.y >= (uint)tam.y) return;
    float2 uv = (float2(id.xy) * 2 + 1) / float2(tam.zw);
    sai1[id.xy] = luma(imgA.SampleLevel(lin, uv, 0).rgb);
}
// níveis seguintes: média de 2x2 do nível anterior
[numthreads(8, 8, 1)]
void lumaN(uint3 id : SV_DispatchThreadID) {
    if (id.x >= (uint)tam.x || id.y >= (uint)tam.y) return;
    float2 uv = (float2(id.xy) * 2 + 1) / float2(tam.zw);
    sai1[id.xy] = LA.SampleLevel(lin, uv, 0);
}

// ---------------------------------------------------------------- busca de movimento
// custo médio de |A(p - v/2) - B(p + v/2)| na janela (v em pixels do nível; amostragem bilinear)
// Fora da imagem não há o que comparar: a toma só conta quando os dois lados (p - v/2 e p + v/2) estão dentro
// (nada de esticar a borda). Sem nenhuma toma válida, custo neutro alto: a suavidade decide.
void toma(float2 o, float2 v, float2 inv, inout float s, inout float n) {
    float2 ua = (o - 0.5 * v) * inv, ub = (o + 0.5 * v) * inv;
    if (ua.x >= 0 && ua.x <= 1 && ua.y >= 0 && ua.y <= 1 && ub.x >= 0 && ub.x <= 1 && ub.y >= 0 && ub.y <= 1) {
        s += abs(LA.SampleLevel(lin, ua, 0) - LB.SampleLevel(lin, ub, 0)); n += 1;
    }
}
float custo(float2 pc, float2 v) {
    float2 inv = 1.0 / float2(tam.xy);
    float s = 0, n = 0;
    [unroll] for (int j = -JANELA; j <= JANELA; j++)
    [unroll] for (int i = -JANELA; i <= JANELA; i++) toma(pc + float2(i, j), v, inv, s, n);
    return n > 0 ? s / n : 0.1;
}
// janela de raio dado em tempo de execução (nível mais grosso: janela maior contra o aliasing)
float custoR(float2 pc, float2 v, int R) {
    float2 inv = 1.0 / float2(tam.xy);
    float s = 0, n = 0;
    [loop] for (int j = -R; j <= R; j++)
    [loop] for (int i = -R; i <= R; i++) toma(pc + float2(i, j), v, inv, s, n);
    return n > 0 ? s / n : 0.1;
}
// candidato de busca: suavidade = distância (L1) até o vetor previsto pelo nível de cima OU até o vetor dominante,
// o que for mais perto; qd > 0 acrescenta uma penalidade que cresce com o quadrado da distância até o centro do
// refino (o refino não "pula" para outro período de uma textura repetida)
void tenta(float2 pc, float2 v, float2 pred, float2 gl, float2 cen, float qd, inout float2 mv, inout float mt, inout float mc) {
    float c = custo(pc, v);
    float d = min(abs(v.x - pred.x) + abs(v.y - pred.y), abs(v.x - gl.x) + abs(v.y - gl.y));
    float2 e = v - cen;
    float t = c + pa.x * (d + qd * 0.5 * dot(e, e));
    if (t < mt) { mt = t; mv = v; mc = c; }
}

// nível mais grosso: busca completa de -4 a +4 (janela 5x5)
[numthreads(8, 8, 1)]
void grosso(uint3 id : SV_DispatchThreadID) {
    if (id.x >= (uint)tam.x || id.y >= (uint)tam.y) return;
    float2 pc = float2(id.xy) + 0.5;
    float2 mv = 0; float mt = 1e9, mc = 0;
    [loop] for (int vy = -4; vy <= 4; vy++)
    [loop] for (int vx = -4; vx <= 4; vx++) {
        float2 v = float2(vx, vy);
        float c = custoR(pc, v, 2);
        float t = c + pa.x * 0.25 * (abs(v.x) + abs(v.y)); // empate: movimento pequeno
        if (t < mt) { mt = t; mv = v; mc = c; }
    }
    sai4[id.xy] = float4(mv, mc, 0);
}

// níveis finos: candidatos = vetores dos vizinhos 3x3 do nível de cima (x2), o vetor dominante do nível de cima (x2),
// o vetor do par anterior na mesma posição (movimento de jogo é contínuo) e zero; depois refina -2..+2
[numthreads(8, 8, 1)]
void fino(uint3 id : SV_DispatchThreadID) {
    if (id.x >= (uint)tam.x || id.y >= (uint)tam.y) return;
    float2 pc = float2(id.xy) + 0.5;
    int2 c = int2(id.xy) >> 1, lim = tam.zw - 1;
    float2 pred = cima.Load(int3(min(c, lim), 0)).xy * 2;
    float2 gl = float2(glob.Load(int3(0, 0, 0)), glob.Load(int3(1, 0, 0))) * 2;
    float2 tp = temporal.Load(int3(id.xy, 0)).xy;
    float2 mv = pred; float mt = 1e9, mc = 0;
    tenta(pc, pred, pred, gl, pred, 0, mv, mt, mc);
    tenta(pc, gl, pred, gl, gl, 0, mv, mt, mc);
    tenta(pc, tp, pred, gl, tp, 0, mv, mt, mc);
    tenta(pc, 0, pred, gl, 0, 0, mv, mt, mc);
    [loop] for (int dy = -1; dy <= 1; dy++)
    [loop] for (int dx = -1; dx <= 1; dx++) {
        float2 vn = cima.Load(int3(clamp(c + int2(dx, dy), 0, lim), 0)).xy * 2;
        tenta(pc, vn, pred, gl, vn, 0, mv, mt, mc);
    }
    float2 centro = mv;
    [loop] for (int ry = -2; ry <= 2; ry++)
    [loop] for (int rx = -2; rx <= 2; rx++)
        if (rx != 0 || ry != 0) tenta(pc, centro + float2(rx, ry), pred, gl, centro, 1, mv, mt, mc);
#if SUB
    centro = mv;
    [loop] for (int sy = -1; sy <= 1; sy++)
    [loop] for (int sx = -1; sx <= 1; sx++)
        if (sx != 0 || sy != 0) tenta(pc, centro + 0.5 * float2(sx, sy), pred, gl, centro, 1, mv, mt, mc);
#endif
    sai4[id.xy] = float4(mv, mc, 0);
}

// mediana 3x3 de cada componente do vetor (o custo passa direto)
float med9(float a0, float a1, float a2, float a3, float a4, float a5, float a6, float a7, float a8) {
    float v[9] = { a0, a1, a2, a3, a4, a5, a6, a7, a8 };
    [unroll] for (int i = 0; i < 5; i++)
    [unroll] for (int j = i + 1; j < 9; j++) { float lo = min(v[i], v[j]), hi = max(v[i], v[j]); v[i] = lo; v[j] = hi; }
    return v[4];
}
[numthreads(8, 8, 1)]
void mediana(uint3 id : SV_DispatchThreadID) {
    if (id.x >= (uint)tam.x || id.y >= (uint)tam.y) return;
    int2 lim = tam.xy - 1;
    float4 n[9];
    [unroll] for (int k = 0; k < 9; k++) n[k] = campoEnt.Load(int3(clamp(int2(id.xy) + int2(k % 3 - 1, k / 3 - 1), 0, lim), 0));
    float x = med9(n[0].x, n[1].x, n[2].x, n[3].x, n[4].x, n[5].x, n[6].x, n[7].x, n[8].x);
    float y = med9(n[0].y, n[1].y, n[2].y, n[3].y, n[4].y, n[5].y, n[6].y, n[7].y, n[8].y);
    sai4[id.xy] = float4(x, y, n[4].z, 0);
}

// custo médio do campo (nível 0) numa grade fixa de 64x64 pontos: um único grupo, sem voltar nada à CPU
// Mesmo shader, modo 1 (pb.z = 1): vetor dominante do campo deste nível. 256 pontos da grade; cada um conta
// quantos outros estão a no máximo 1 pixel (L1) de distância; vence o mais votado e o resultado é a média dos
// que votaram nele. Saída: textura 2x1 (x, y).
groupshared float2 gv[256]; groupshared float gn[256]; groupshared float2 gm[256];
groupshared float soma[256];
[numthreads(256, 1, 1)]
void custoMed(uint3 t : SV_GroupThreadID) {
    if (pb.z > 0.5) {
        int2 pg = int2((float2(t.x % 16, t.x / 16) + 0.5) / 16.0 * float2(tam.xy));
        gv[t.x] = campoEnt.Load(int3(pg, 0)).xy;
        GroupMemoryBarrierWithGroupSync();
        float n = 0; float2 sv = 0;
        for (uint j = 0; j < 256; j++) {
            float2 dd = abs(gv[j] - gv[t.x]);
            if (dd.x + dd.y <= 1.0) { n += 1; sv += gv[j]; }
        }
        gn[t.x] = n; gm[t.x] = sv / n;
        GroupMemoryBarrierWithGroupSync();
        if (t.x == 0) {
            uint b = 0;
            for (uint j2 = 1; j2 < 256; j2++) if (gn[j2] > gn[b]) b = j2;
            sai1[uint2(0, 0)] = gm[b].x; sai1[uint2(1, 0)] = gm[b].y;
        }
        return;
    }
    float s = 0;
    for (uint i = t.x; i < 4096; i += 256) {
        int2 p = int2((float2(i % 64, i / 64) + 0.5) / 64.0 * float2(tam.xy));
        s += campoEnt.Load(int3(p, 0)).z;
    }
    soma[t.x] = s;
    GroupMemoryBarrierWithGroupSync();
    for (uint d = 128; d > 0; d >>= 1) {
        if (t.x < d) soma[t.x] += soma[t.x + d];
        GroupMemoryBarrierWithGroupSync();
    }
    if (t.x == 0) sai1[uint2(0, 0)] = soma[0] / 4096.0;
}

// ---------------------------------------------------------------- síntese (resolução cheia)
struct P { float4 p : SV_Position; float2 t : TEXCOORD; };
P vs(uint i : SV_VertexID) {
    float2 u = float2(i & 1, i >> 1); P o;
    o.p = float4(u.x * 2 - 1, 1 - u.y * 2, 0, 1); o.t = u; return o;
}
bool dentro(float2 u) { return u.x >= 0 && u.x <= 1 && u.y >= 0 && u.y <= 1; }
float4 ps(P i) : SV_Target {
    float2 inv = 1.0 / float2(tam.xy);
    float3 a0 = imgA.SampleLevel(lin, i.t, 0).rgb, b0 = imgB.SampleLevel(lin, i.t, 0).rgb;
    // dos 16 vetores do nível 0 mais próximos (4x4), fica o que melhor casa A com B neste pixel (bordas de objetos
    // sem halo: um vetor "emprestado" do fundo não vence na beira do objeto). v em pixels do nível 0 (= 2 pixels
    // cheios no total, 1 de cada lado)
    int2 t0 = tam.zw;
    float2 pf = i.t * float2(t0) - 0.5; int2 base = (int2)floor(pf);
    // Oclusão: onde A e B não casam, o pixel só aparece em um dos quadros. Se A(p) é explicado pelo movimento
    // (casa com B mais adiante), é o objeto que saiu dali e o meio mostra o fundo de B; se B(p) é explicado pelo
    // movimento vindo de A, é o objeto que chegou e o meio mostra o fundo de A. Vale o vetor que melhor explica
    // um dos dois lados; sem diferença clara: média.
    float3 a = a0, b = b0; float erro = 1e9, melhorExp = 1e9, dOcl = 0;
    float2 vc = campoPs.SampleLevel(lin, i.t, 0).xy; // vetor suave do campo (referência para os casos de borda)
    [loop] for (int k = 0; k < 16; k++) {
        float2 v = campoPs.Load(int3(clamp(base + int2(k & 3, k >> 2) - 1, 0, t0 - 1), 0)).xy;
        float2 ua = i.t - v * inv, ub = i.t + v * inv;
        bool ia = dentro(ua), ib = dentro(ub);
        float3 ak = imgA.SampleLevel(lin, ua, 0).rgb, bk = imgB.SampleLevel(lin, ub, 0).rgb;
        float ek;
        // por onde entra conteúdo novo um dos lados cai fora da imagem: usa só o lado de dentro (sem esticar a
        // borda). Erro baixo, mas acima de um casamento perfeito, e o vetor mais parecido com o do campo ganha.
        if (ia && ib) ek = dot(abs(ak - bk), float3(1, 1, 1)) / 3;
        else if (ia || ib) { if (ia) bk = ak; else ak = bk; ek = 0.008 + 0.0005 * (abs(v.x - vc.x) + abs(v.y - vc.y)); }
        else { ak = a0; bk = b0; ek = 0.05; }
        if (ek < erro) { erro = ek; a = ak; b = bk; }
    }
    // só nos pixels que não casaram: vetores também de mais longe (2, 5 e 9 pixels do nível 0, 8 direções),
    // porque o vetor do objeto que explica a oclusão fica do outro lado da faixa
    static const int2 dirs[8] = { int2(1, 0), int2(-1, 0), int2(0, 1), int2(0, -1), int2(1, 1), int2(-1, 1), int2(1, -1), int2(-1, -1) };
    if (erro > pa.y) {
        [loop] for (int m = 0; m < 24; m++) {
            int2 d = dirs[m & 7] * (m < 8 ? 2 : m < 16 ? 5 : 9);
            float2 v = campoPs.Load(int3(clamp(base + d, 0, t0 - 1), 0)).xy;
            float2 uA = i.t - 2 * v * inv, uB = i.t + 2 * v * inv;
            float eB = dentro(uA) ? dot(abs(b0 - imgA.SampleLevel(lin, uA, 0).rgb), float3(1, 1, 1)) / 3 : 1;
            float eA = dentro(uB) ? dot(abs(a0 - imgB.SampleLevel(lin, uB, 0).rgb), float3(1, 1, 1)) / 3 : 1;
            if (min(eA, eB) < melhorExp) { melhorExp = min(eA, eB); dOcl = eB - eA; }
        }
    }
    // só confia se um dos lados ficou bem explicado pelo movimento
    float wB = lerp(0.5, 0.5 + 0.5 * clamp(dOcl / 0.1, -1, 1), 1 - smoothstep(0.015, 0.05, melhorExp));
    float3 r = lerp(0.5 * (a + b), lerp(a0, b0, wB), smoothstep(pa.y, pa.z, erro));
    // troca de cena: não cria nada, repete o quadro B
    float troca = smoothstep(pb.x, pb.y, custoMedio.Load(int3(0, 0, 0)));
    return float4(lerp(r, b0, troca), 1);
}
