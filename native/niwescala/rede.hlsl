// Uma camada da rede neural do Niw Escala (compilada no build pelo fxc em 6 variantes; ver build.ps1 e rede.h).
// CIN/COUT: canais; PRIMEIRA lê a imagem do jogo; ULTIMA monta os 2x2 pixels da imagem aumentada.
#define NIN ((CIN + 3) / 4)
cbuffer pesos : register(b0) { float4 W[COUT * 9 * NIN]; float4 B[(COUT + 3) / 4]; };
cbuffer tamanho : register(b1) { int4 tam; };
#if PRIMEIRA
Texture2D<float4> ent : register(t0);
#else
Texture2DArray<float4> ent : register(t0);
#endif
#if ULTIMA
Texture2D<float4> img : register(t1);
SamplerState linear_ : register(s0);
RWTexture2D<unorm float4> sai : register(u0);
#else
RWTexture2DArray<float4> sai : register(u0);
#endif
float4 le(int2 p, int s) {
    if (p.x < 0 || p.y < 0 || p.x >= tam.x || p.y >= tam.y) return 0;
#if PRIMEIRA
    return float4(ent.Load(int3(p, 0)).rgb, 0);
#else
    return ent.Load(int4(p, s, 0));
#endif
}
[numthreads(8, 8, 1)]
void cs(uint3 id : SV_DispatchThreadID) {
    int2 q = int2(id.xy);
    if (q.x >= tam.x || q.y >= tam.y) return;
    float acc[COUT];
    [unroll] for (int o = 0; o < COUT; o++) acc[o] = B[o / 4][o % 4];
    [unroll] for (int ky = 0; ky < 3; ky++)
    [unroll] for (int kx = 0; kx < 3; kx++)
    [unroll] for (int s = 0; s < NIN; s++) {
        float4 v = le(q + int2(kx - 1, ky - 1), s);
        [unroll] for (int o = 0; o < COUT; o++) acc[o] += dot(v, W[((o * 3 + ky) * 3 + kx) * NIN + s]);
    }
#if ULTIMA
    float2 grande = float2(tam.xy * 2);
    [unroll] for (int dy = 0; dy < 2; dy++)
    [unroll] for (int dx = 0; dx < 2; dx++) {
        int2 g = q * 2 + int2(dx, dy);
        float3 base = img.SampleLevel(linear_, (float2(g) + 0.5) / grande, 0).rgb;
        float3 c = float3(acc[0 * 4 + dy * 2 + dx], acc[1 * 4 + dy * 2 + dx], acc[2 * 4 + dy * 2 + dx]);
        sai[g] = float4(saturate(base + c), 1);
    }
#else
    [unroll] for (int s2 = 0; s2 < (COUT + 3) / 4; s2++)
        sai[uint3(q, s2)] = max(float4(acc[s2 * 4], acc[min(s2 * 4 + 1, COUT - 1)], acc[min(s2 * 4 + 2, COUT - 1)], acc[min(s2 * 4 + 3, COUT - 1)]), 0);
#endif
}
