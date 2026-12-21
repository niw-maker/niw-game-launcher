// Niw Escala — rede neural de aumento 2x rodando na placa de vídeo (compute shaders do D3D11), para placas sem
// a IA da NVIDIA (AMD, Intel antigas). Treinada em rede/treina.py com imagens de jogos; os pesos ficam em
// rede_forte.h (16 canais, placas dedicadas) e rede_leve.h (8 canais, placas integradas).
// Cada camada é uma convolução 3x3 (com ReLU, menos a última). A última gera 12 canais = 2x2 pixels RGB,
// somados ao aumento bilinear da imagem do jogo, exatamente como no treino.
#pragma once
#include "rede_forte.h"
#include "rede_leve.h"
#include "rede_maior.h"
// (os shaders ficam em rede.hlsl e são compilados pelo build.ps1 em rede_cs.h)

struct PesosRede { int canais, camadas; const float *p[8]; const float *b[8]; };
static const PesosRede REDE_FORTE = { FORTE_CANAIS, FORTE_CAMADAS, { FORTE_P0, FORTE_P1, FORTE_P2, FORTE_P3, FORTE_P4 }, { FORTE_B0, FORTE_B1, FORTE_B2, FORTE_B3, FORTE_B4 } };
static const PesosRede REDE_MAIOR = { MAIOR_CANAIS, MAIOR_CAMADAS, { MAIOR_P0, MAIOR_P1, MAIOR_P2, MAIOR_P3, MAIOR_P4, MAIOR_P5 }, { MAIOR_B0, MAIOR_B1, MAIOR_B2, MAIOR_B3, MAIOR_B4, MAIOR_B5 } };
static const PesosRede REDE_LEVE = { LEVE_CANAIS, LEVE_CAMADAS, { LEVE_P0, LEVE_P1, LEVE_P2, LEVE_P3 }, { LEVE_B0, LEVE_B1, LEVE_B2, LEVE_B3 } };

// shaders das camadas, já compilados no build (rede.hlsl → rede_cs.h pelo fxc)
#include "rede_cs.h"

struct Rede {
    const PesosRede *pr = nullptr;
    std::vector<winrt::com_ptr<ID3D11ComputeShader>> cs;
    std::vector<winrt::com_ptr<ID3D11Buffer>> cb;
    winrt::com_ptr<ID3D11Texture2D> mapa[2];               // camadas do meio (ida e volta), canais/4 fatias RGBA16F
    winrt::com_ptr<ID3D11ShaderResourceView> mapaSrv[2];
    winrt::com_ptr<ID3D11UnorderedAccessView> mapaUav[2];
    winrt::com_ptr<ID3D11Texture2D> saida;                  // imagem aumentada 2x
    winrt::com_ptr<ID3D11ShaderResourceView> saidaSrv, entSrv;
    winrt::com_ptr<ID3D11UnorderedAccessView> saidaUav;
    winrt::com_ptr<ID3D11SamplerState> linear_;
    winrt::com_ptr<ID3D11Buffer> cbTam;                     // tamanho da imagem do jogo (b1)
    UINT w = 0, h = 0;
};

// compila as camadas e copia os pesos para os constant buffers
static bool preparaRede(ID3D11Device *dev, Rede &r, const PesosRede *pr) {
    r.pr = pr; r.cs.clear(); r.cb.clear();
    for (int k = 0; k < pr->camadas; k++) {
        int cin = k == 0 ? 3 : pr->canais, cout = k == pr->camadas - 1 ? 12 : pr->canais, nin = (cin + 3) / 4;
        // variante já compilada: primeira, do meio ou última, da rede forte ou leve
        bool prim = k == 0, ult = k == pr->camadas - 1;
        const void *cod; SIZE_T tamCod;
#define VARIANTE(P, M, U) if (prim) { cod = P; tamCod = sizeof P; } else if (ult) { cod = U; tamCod = sizeof U; } else { cod = M; tamCod = sizeof M; }
        if (pr->canais == 24) { VARIANTE(CS_M0, CS_MM, CS_MU) }
        else if (pr->canais == 16) { VARIANTE(CS_F0, CS_FM, CS_FU) }
        else { VARIANTE(CS_L0, CS_LM, CS_LU) }
#undef VARIANTE
        winrt::com_ptr<ID3D11ComputeShader> c;
        if (FAILED(dev->CreateComputeShader(cod, tamCod, nullptr, c.put()))) { logf_("rede: a placa recusou o shader da camada %d", k); return false; }
        r.cs.push_back(c);
        // constant buffer: pesos + vieses, em float4
        std::vector<float> dados(cout * 9 * nin * 4 + ((cout + 3) / 4) * 4, 0.f);
        const float *p = pr->p[k], *bias = pr->b[k];
        for (int o = 0; o < cout; o++) for (int ky = 0; ky < 3; ky++) for (int kx = 0; kx < 3; kx++) for (int i = 0; i < cin; i++)
            dados[(((o * 3 + ky) * 3 + kx) * nin + i / 4) * 4 + i % 4] = p[((o * cin + i) * 3 + ky) * 3 + kx];
        for (int o = 0; o < cout; o++) dados[cout * 9 * nin * 4 + o] = bias[o];
        D3D11_BUFFER_DESC bd = {}; bd.ByteWidth = (UINT)((dados.size() * 4 + 15) & ~15); bd.Usage = D3D11_USAGE_IMMUTABLE; bd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        dados.resize(bd.ByteWidth / 4, 0.f);
        D3D11_SUBRESOURCE_DATA sd = { dados.data(), 0, 0 };
        winrt::com_ptr<ID3D11Buffer> cbuf;
        if (FAILED(dev->CreateBuffer(&bd, &sd, cbuf.put()))) return false;
        r.cb.push_back(cbuf);
    }
    D3D11_SAMPLER_DESC sm = {}; sm.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR; sm.AddressU = sm.AddressV = sm.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP; sm.MaxLOD = D3D11_FLOAT32_MAX;
    dev->CreateSamplerState(&sm, r.linear_.put());
    D3D11_BUFFER_DESC bt = {}; bt.ByteWidth = 16; bt.Usage = D3D11_USAGE_DEFAULT; bt.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    return SUCCEEDED(dev->CreateBuffer(&bt, nullptr, r.cbTam.put()));
}

// texturas do tamanho da imagem do jogo
static bool tamanhoRede(ID3D11Device *dev, Rede &r, ID3D11Texture2D *ent, UINT w, UINT h) {
    r.w = w; r.h = h;
    D3D11_TEXTURE2D_DESC td = {}; td.Width = w; td.Height = h; td.MipLevels = 1; td.ArraySize = (r.pr->canais + 3) / 4;
    td.Format = DXGI_FORMAT_R16G16B16A16_FLOAT; td.SampleDesc.Count = 1; td.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_UNORDERED_ACCESS;
    for (int k = 0; k < 2; k++) {
        r.mapa[k] = nullptr; r.mapaSrv[k] = nullptr; r.mapaUav[k] = nullptr;
        if (FAILED(dev->CreateTexture2D(&td, nullptr, r.mapa[k].put()))) return false;
        dev->CreateShaderResourceView(r.mapa[k].get(), nullptr, r.mapaSrv[k].put());
        dev->CreateUnorderedAccessView(r.mapa[k].get(), nullptr, r.mapaUav[k].put());
    }
    td.Width = w * 2; td.Height = h * 2; td.ArraySize = 1; td.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    r.saida = nullptr; r.saidaSrv = nullptr; r.saidaUav = nullptr; r.entSrv = nullptr;
    if (FAILED(dev->CreateTexture2D(&td, nullptr, r.saida.put()))) return false;
    dev->CreateShaderResourceView(r.saida.get(), nullptr, r.saidaSrv.put());
    dev->CreateUnorderedAccessView(r.saida.get(), nullptr, r.saidaUav.put());
    return SUCCEEDED(dev->CreateShaderResourceView(ent, nullptr, r.entSrv.put()));
}

// roda as camadas; a imagem aumentada fica em r.saida
static void rodaRede(ID3D11DeviceContext *ctx, Rede &r) {
    int tam[4] = { (int)r.w, (int)r.h, 0, 0 };
    int n = r.pr->camadas;
    ctx->UpdateSubresource(r.cbTam.get(), 0, nullptr, tam, 0, 0);
    ID3D11ShaderResourceView *nenhumSrv[2] = {}; ID3D11UnorderedAccessView *nenhumUav = nullptr;
    for (int k = 0; k < n; k++) {
        ID3D11ShaderResourceView *srv[2] = { k == 0 ? r.entSrv.get() : r.mapaSrv[(k - 1) % 2].get(), k == n - 1 ? r.entSrv.get() : nullptr };
        ID3D11UnorderedAccessView *uav = k == n - 1 ? r.saidaUav.get() : r.mapaUav[k % 2].get();
        ID3D11Buffer *cb[2] = { r.cb[k].get(), r.cbTam.get() }; ID3D11SamplerState *sm = r.linear_.get();
        ctx->CSSetShader(r.cs[k].get(), nullptr, 0);
        ctx->CSSetConstantBuffers(0, 2, cb);
        ctx->CSSetShaderResources(0, 2, srv);
        ctx->CSSetSamplers(0, 1, &sm);
        ctx->CSSetUnorderedAccessViews(0, 1, &uav, nullptr);
        ctx->Dispatch((r.w + 7) / 8, (r.h + 7) / 8, 1);
        ctx->CSSetShaderResources(0, 2, nenhumSrv);
        ctx->CSSetUnorderedAccessViews(0, 1, &nenhumUav, nullptr);
    }
}
