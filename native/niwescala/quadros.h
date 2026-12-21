// Niw Escala — geração de quadros (interpolação) por compute shaders: qualquer placa. O algoritmo está explicado
// em quadros.hlsl; os shaders são compilados no build (fxc) para quadros_cs.h.
// Uso: preparaQuadros uma vez; tamanhoQuadros quando o tamanho do jogo muda; piramideQuadros para cada quadro real
// novo (guardada no espaço i = 0 ou 1); geraQuadro cria o quadro do meio entre o espaço iA (anterior) e iB (atual).
#pragma once
#include "quadros_cs.h"

static const int Q_NIV_MAX = 8;

// ajuste fino do algoritmo (custo = diferença média de luminância, 0 a 1)
struct ParQuadros {
    float lambda = 0.003f;                  // peso da suavidade do campo de movimento
    float erroBaixo = 0.012f, erroAlto = 0.05f; // diferença a×b que começa/termina a cair para o tratamento de oclusão (ou média)
    float trocaBaixo = 0.012f, trocaAlto = 0.025f; // custo médio que começa/termina de contar como troca de cena
};

struct TexQ { winrt::com_ptr<ID3D11Texture2D> t; winrt::com_ptr<ID3D11ShaderResourceView> srv; winrt::com_ptr<ID3D11UnorderedAccessView> uav; };

struct Quadros {
    winrt::com_ptr<ID3D11ComputeShader> csLuma0, csLumaN, csGrosso, csFino, csFino0, csMediana, csCusto;
    winrt::com_ptr<ID3D11VertexShader> vs; winrt::com_ptr<ID3D11PixelShader> ps;
    winrt::com_ptr<ID3D11Buffer> cb; winrt::com_ptr<ID3D11SamplerState> amostra;
    TexQ lum[2][Q_NIV_MAX], campo[Q_NIV_MAX], campoM[Q_NIV_MAX], custo;
    TexQ campoP[Q_NIV_MAX]; // campo mediano do par anterior (candidato temporal)
    TexQ glob[Q_NIV_MAX];   // vetor dominante de cada nível (2x1: x, y)
    float modo = 0;         // 1 = o shader custoMed calcula o vetor dominante em vez do custo médio
    int niv = 0; UINT w = 0, h = 0, nw[Q_NIV_MAX] = {}, nh[Q_NIV_MAX] = {};
    ParQuadros par;
};

static bool preparaQuadros(ID3D11Device *dev, Quadros &q) {
    struct { winrt::com_ptr<ID3D11ComputeShader> *c; const void *cod; SIZE_T n; } cs[] = {
        { &q.csLuma0, Q_LUMA0, sizeof Q_LUMA0 }, { &q.csLumaN, Q_LUMAN, sizeof Q_LUMAN }, { &q.csGrosso, Q_GROSSO, sizeof Q_GROSSO },
        { &q.csFino, Q_FINO, sizeof Q_FINO }, { &q.csFino0, Q_FINO0, sizeof Q_FINO0 }, { &q.csMediana, Q_MEDIANA, sizeof Q_MEDIANA },
        { &q.csCusto, Q_CUSTO, sizeof Q_CUSTO } };
    for (auto &s : cs) if (FAILED(dev->CreateComputeShader(s.cod, s.n, nullptr, s.c->put()))) { logf_("quadros: a placa recusou um shader"); return false; }
    if (FAILED(dev->CreateVertexShader(Q_VS, sizeof Q_VS, nullptr, q.vs.put())) || FAILED(dev->CreatePixelShader(Q_PS, sizeof Q_PS, nullptr, q.ps.put()))) { logf_("quadros: a placa recusou o shader de síntese"); return false; }
    D3D11_SAMPLER_DESC sm = {}; sm.Filter = D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT; sm.AddressU = sm.AddressV = sm.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP; sm.MaxLOD = D3D11_FLOAT32_MAX;
    if (FAILED(dev->CreateSamplerState(&sm, q.amostra.put()))) return false;
    D3D11_BUFFER_DESC bd = {}; bd.ByteWidth = 48; bd.Usage = D3D11_USAGE_DEFAULT; bd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    return SUCCEEDED(dev->CreateBuffer(&bd, nullptr, q.cb.put()));
}

static bool criaTexQ(ID3D11Device *dev, TexQ &t, UINT w, UINT h, DXGI_FORMAT f) {
    D3D11_TEXTURE2D_DESC td = {}; td.Width = w; td.Height = h; td.MipLevels = 1; td.ArraySize = 1; td.Format = f; td.SampleDesc.Count = 1;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_UNORDERED_ACCESS;
    t.t = nullptr; t.srv = nullptr; t.uav = nullptr;
    return SUCCEEDED(dev->CreateTexture2D(&td, nullptr, t.t.put())) && SUCCEEDED(dev->CreateShaderResourceView(t.t.get(), nullptr, t.srv.put())) &&
           SUCCEEDED(dev->CreateUnorderedAccessView(t.t.get(), nullptr, t.uav.put()));
}

// texturas de trabalho para jogo w x h: nível 0 = metade; cada nível seguinte metade, até o menor lado < 32
static bool tamanhoQuadros(ID3D11Device *dev, Quadros &q, UINT w, UINT h) {
    UINT f1 = 0, f2 = 0;
    dev->CheckFormatSupport(DXGI_FORMAT_R16_FLOAT, &f1);
    dev->CheckFormatSupport(DXGI_FORMAT_R16G16B16A16_FLOAT, &f2);
    const UINT quer = D3D11_FORMAT_SUPPORT_SHADER_SAMPLE | D3D11_FORMAT_SUPPORT_TYPED_UNORDERED_ACCESS_VIEW;
    if ((f1 & quer) != quer || (f2 & quer) != quer) { logf_("quadros: a placa não aceita as texturas de trabalho"); return false; }
    q.w = w; q.h = h; q.niv = 0;
    UINT lw = (w + 1) / 2, lh = (h + 1) / 2;
    for (;;) {
        q.nw[q.niv] = lw; q.nh[q.niv] = lh; q.niv++;
        if (std::min(lw, lh) < 32 || q.niv >= Q_NIV_MAX) break;
        lw = (lw + 1) / 2; lh = (lh + 1) / 2;
    }
    for (int k = 0; k < q.niv; k++) {
        if (!criaTexQ(dev, q.lum[0][k], q.nw[k], q.nh[k], DXGI_FORMAT_R16_FLOAT) || !criaTexQ(dev, q.lum[1][k], q.nw[k], q.nh[k], DXGI_FORMAT_R16_FLOAT) ||
            !criaTexQ(dev, q.campo[k], q.nw[k], q.nh[k], DXGI_FORMAT_R16G16B16A16_FLOAT) || !criaTexQ(dev, q.campoM[k], q.nw[k], q.nh[k], DXGI_FORMAT_R16G16B16A16_FLOAT) ||
            !criaTexQ(dev, q.campoP[k], q.nw[k], q.nh[k], DXGI_FORMAT_R16G16B16A16_FLOAT) || !criaTexQ(dev, q.glob[k], 2, 1, DXGI_FORMAT_R32_FLOAT)) return false;
    }
    { ID3D11DeviceContext *c = nullptr; dev->GetImmediateContext(&c); // o par anterior começa sem movimento
      const float zero[4] = {}; for (int k = 0; k < q.niv; k++) { c->ClearUnorderedAccessViewFloat(q.campoP[k].uav.get(), zero); c->ClearUnorderedAccessViewFloat(q.glob[k].uav.get(), zero); } c->Release(); }
    return criaTexQ(dev, q.custo, 1, 1, DXGI_FORMAT_R32_FLOAT);
}

static void parametrosQ(ID3D11DeviceContext *ctx, Quadros &q, int tx, int ty, int tz, int tw) {
    struct { int tam[4]; float pa[4], pb[4]; } p = { { tx, ty, tz, tw }, { q.par.lambda, q.par.erroBaixo, q.par.erroAlto, 0 }, { q.par.trocaBaixo, q.par.trocaAlto, q.modo, 0 } };
    ctx->UpdateSubresource(q.cb.get(), 0, nullptr, &p, 0, 0);
}
// um dispatch de compute com os recursos dados; solta tudo depois
static void despachaQ(ID3D11DeviceContext *ctx, Quadros &q, ID3D11ComputeShader *cs, ID3D11ShaderResourceView *const *srv, int slot0, int nSrv, ID3D11UnorderedAccessView *uav, UINT gx, UINT gy) {
    ID3D11Buffer *cb = q.cb.get(); ID3D11SamplerState *sm = q.amostra.get();
    ctx->CSSetShader(cs, nullptr, 0); ctx->CSSetConstantBuffers(0, 1, &cb); ctx->CSSetSamplers(0, 1, &sm);
    ctx->CSSetShaderResources(slot0, nSrv, srv); ctx->CSSetUnorderedAccessViews(0, 1, &uav, nullptr);
    ctx->Dispatch(gx, gy, 1);
    ID3D11ShaderResourceView *nenhum[4] = {}; ID3D11UnorderedAccessView *nada = nullptr;
    ctx->CSSetShaderResources(slot0, nSrv, nenhum); ctx->CSSetUnorderedAccessViews(0, 1, &nada, nullptr);
}

// pirâmide de luminância de um quadro real (imagem cheia em srvJogo) no espaço i
static void piramideQuadros(ID3D11DeviceContext *ctx, Quadros &q, int i, ID3D11ShaderResourceView *srvJogo) {
    for (int k = 0; k < q.niv; k++) {
        UINT gx = (q.nw[k] + 7) / 8, gy = (q.nh[k] + 7) / 8;
        if (k == 0) {
            parametrosQ(ctx, q, q.nw[0], q.nh[0], q.w, q.h);
            despachaQ(ctx, q, q.csLuma0.get(), &srvJogo, 0, 1, q.lum[i][0].uav.get(), gx, gy);
        } else {
            parametrosQ(ctx, q, q.nw[k], q.nh[k], q.nw[k - 1], q.nh[k - 1]);
            ID3D11ShaderResourceView *s = q.lum[i][k - 1].srv.get();
            despachaQ(ctx, q, q.csLumaN.get(), &s, 4, 1, q.lum[i][k].uav.get(), gx, gy);
        }
    }
}

// cria o quadro do meio entre A (espaço iA, imagem srvA) e B (espaço iB, imagem srvB) dentro de destino (render target w x h)
static void geraQuadro(ID3D11DeviceContext *ctx, Quadros &q, int iA, int iB, ID3D11ShaderResourceView *srvA, ID3D11ShaderResourceView *srvB, ID3D11RenderTargetView *destino) {
    for (int k = q.niv - 1; k >= 0; k--) {
        UINT gx = (q.nw[k] + 7) / 8, gy = (q.nh[k] + 7) / 8;
        bool topo = k == q.niv - 1;
        parametrosQ(ctx, q, q.nw[k], q.nh[k], topo ? 0 : q.nw[k + 1], topo ? 0 : q.nh[k + 1]);
        ID3D11ShaderResourceView *s[4] = { q.lum[iA][k].srv.get(), q.lum[iB][k].srv.get(), nullptr, topo ? nullptr : q.campoM[k + 1].srv.get() };
        // t4,t5 = luminâncias; t7 = campo do nível de cima (os dois blocos de slots ficam separados)
        ID3D11ShaderResourceView *lums[2] = { s[0], s[1] };
        // t7 = campo do nível de cima, t8 = vetor dominante do nível de cima, t9 = campo do par anterior (neste nível)
        ID3D11ShaderResourceView *cima[3] = { s[3], topo ? nullptr : q.glob[k + 1].srv.get(), q.campoP[k].srv.get() };
        ID3D11Buffer *cb = q.cb.get(); ID3D11SamplerState *sm = q.amostra.get();
        ctx->CSSetShader(topo ? q.csGrosso.get() : k == 0 ? q.csFino0.get() : q.csFino.get(), nullptr, 0);
        ctx->CSSetConstantBuffers(0, 1, &cb); ctx->CSSetSamplers(0, 1, &sm);
        ctx->CSSetShaderResources(4, 2, lums); ctx->CSSetShaderResources(7, 3, cima);
        ID3D11UnorderedAccessView *uav = q.campo[k].uav.get(); ctx->CSSetUnorderedAccessViews(0, 1, &uav, nullptr);
        ctx->Dispatch(gx, gy, 1);
        ID3D11ShaderResourceView *nenhum[3] = {}; ID3D11UnorderedAccessView *nada = nullptr;
        ctx->CSSetShaderResources(4, 2, nenhum); ctx->CSSetShaderResources(7, 3, nenhum); ctx->CSSetUnorderedAccessViews(0, 1, &nada, nullptr);
        // mediana do campo deste nível
        ID3D11ShaderResourceView *bruto = q.campo[k].srv.get();
        despachaQ(ctx, q, q.csMediana.get(), &bruto, 6, 1, q.campoM[k].uav.get(), gx, gy);
        // vetor dominante deste nível (candidato de todos os níveis abaixo)
        if (k > 0) {
            ID3D11ShaderResourceView *med = q.campoM[k].srv.get();
            q.modo = 1; parametrosQ(ctx, q, q.nw[k], q.nh[k], 0, 0);
            despachaQ(ctx, q, q.csCusto.get(), &med, 6, 1, q.glob[k].uav.get(), 1, 1);
            q.modo = 0;
        }
    }
    // custo médio (troca de cena), tudo na placa
    parametrosQ(ctx, q, q.nw[0], q.nh[0], 0, 0);
    ID3D11ShaderResourceView *m0 = q.campoM[0].srv.get();
    despachaQ(ctx, q, q.csCusto.get(), &m0, 6, 1, q.custo.uav.get(), 1, 1);
    // síntese na resolução cheia
    parametrosQ(ctx, q, q.w, q.h, q.nw[0], q.nh[0]);
    D3D11_VIEWPORT vp = { 0, 0, (float)q.w, (float)q.h, 0, 1 };
    ID3D11Buffer *cb = q.cb.get(); ID3D11SamplerState *sm = q.amostra.get();
    ID3D11ShaderResourceView *ps[4] = { srvA, srvB, q.campoM[0].srv.get(), q.custo.srv.get() };
    ctx->OMSetRenderTargets(1, &destino, nullptr); ctx->OMSetBlendState(nullptr, nullptr, 0xFFFFFFFF);
    ctx->RSSetViewports(1, &vp); ctx->IASetInputLayout(nullptr); ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
    ctx->VSSetShader(q.vs.get(), nullptr, 0); ctx->PSSetShader(q.ps.get(), nullptr, 0);
    ctx->PSSetConstantBuffers(0, 1, &cb); ctx->PSSetSamplers(0, 1, &sm); ctx->PSSetShaderResources(0, 4, ps);
    ctx->Draw(4, 0);
    ID3D11ShaderResourceView *nenhum[4] = {}; ctx->PSSetShaderResources(0, 4, nenhum);
    ID3D11RenderTargetView *nadaRt = nullptr; ctx->OMSetRenderTargets(1, &nadaRt, nullptr);
    // este campo vira o "par anterior" do próximo
    for (int k = 0; k < q.niv; k++) ctx->CopyResource(q.campoP[k].t.get(), q.campoM[k].t.get());
}

// esquece o par anterior (troca de jogo, de tamanho, ou testes independentes)
static void resetaTemporalQ(ID3D11DeviceContext *ctx, Quadros &q) {
    const float zero[4] = {};
    for (int k = 0; k < q.niv; k++) ctx->ClearUnorderedAccessViewFloat(q.campoP[k].uav.get(), zero);
}
