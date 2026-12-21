// Telas do Niw Input (controle próprio do launcher, sem Steam): painel do jogo e seção das Configurações.
import { useEffect, useState } from 'react';
import { CheckCircle2, CircleSlash, Gamepad2, Gauge, Vibrate } from 'lucide-react';
import type { Game, NiwInputLeitura, NiwInputPadrao, NiwInputStatus, OverlayConfig, OverlayJogoEstado, OverlayModo } from '@shared/types';
import { api } from './format';

const PADRAO_TXT: Record<NiwInputPadrao, string> = {
  repacks: 'ligado nos repacks e jogos adicionados',
  todos: 'ligado em todos os jogos que o launcher abre',
  nenhum: 'desligado',
};

/** Painel "Controle" na tela do jogo. */
export function NiwInputJogo({ game, onToast }: { game: Game; onToast: (t: string) => void }) {
  const [st, setSt] = useState<NiwInputStatus | null>(null);
  useEffect(() => {
    void api().niwInputStatus(game.id).then(setSt);
    // a sessão termina: mostra o que aconteceu
    return api().onEvent((e) => { if (e.type === 'game-stopped' && e.gameId === game.id) void api().niwInputStatus(game.id).then(setSt); });
  }, [game.id]);
  if (!st) return null;
  const u = st.ultima;
  return (
    <div className="niw-card">
      <div className="row" style={{ gap: 8 }}>
        <Gamepad2 size={16} />
        <select value={st.modo} disabled={!st.disponivel} onChange={async (e) => {
          setSt(await api().niwInputSetModo(game.id, e.target.value as NiwInputStatus['modo']));
          onToast('Vale na próxima vez que o jogo abrir pelo launcher');
        }}>
          <option value="padrao">Niw Input: padrão</option>
          <option value="ligado">Niw Input: ligado</option>
          <option value="desligado">Niw Input: desligado</option>
        </select>
      </div>
      {!st.disponivel && <div className="muted small">{st.motivo}</div>}
      {st.disponivel && <div className="muted small">{st.ligado ? 'Ligado: o jogo abre com o controle do launcher (DualSense e DualShock viram controle de Xbox, sem Steam).' : 'Desligado: o jogo abre normal.'}</div>}
      {u && (
        <div className="niw-ultima">
          <div className="small muted">Última vez ({new Date(u.quando).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}):</div>
          <Item ok={u.injetado} txt="Niw Input entrou no jogo" />
          {u.siapiUsado && <Item ok txt="O jogo usa o sistema de ações da Steam: o Niw Input respondeu no lugar dela (mapa oficial do jogo)" />}
          {u.siapiMapa && !u.siapiUsado && <Item ok={false} txt="Mapa oficial de controle carregado, mas o jogo ainda não pediu o sistema de ações" />}
          {u.nativo
            ? <Item ok txt="O jogo lê o controle PlayStation sozinho (suporte nativo); o Niw Input ficou só observando" />
            : !u.siapiUsado && <Item ok={u.xinput} txt={u.xinput ? 'O jogo usou o controle do Niw Input' : 'O jogo ainda não pediu controle'} />}
          {u.controles.length > 0 && <Item ok txt={`Controle lido: ${u.controles.join(', ')}`} />}
          {u.consultas > 0 && <Item ok={u.conectado > 0} txt={`O jogo leu o controle ${u.conectado.toLocaleString('pt-BR')} vezes`} />}
          {u.wgi && <Item ok txt="API nova de controles desviada para a XInput" />}
          {u.escondido && <Item ok txt="Controle original escondido (sem controle duplicado)" />}
          {u.overlay && <Item ok txt="Camada da Steam mantida fora do jogo" />}
          {u.xboxSistema > 0 && !u.nativo && u.controles.length > 0 && <div className="warn small">O jogo também viu {u.xboxSistema} controle(s) XInput do sistema (de Xbox ou emulado pela Steam). Se aparecer controle duplicado, ligue nas Configurações a opção de manter a camada da Steam fora.</div>}
          {u.injetado && !u.xinput && !u.nativo && !u.siapiUsado && <div className="muted small">Se o controle não funcionar, o jogo pode usar só DirectInput. Use o botão Feedback com o nome do jogo.</div>}
        </div>
      )}
    </div>
  );
}

const CANTO_TXT = ['canto superior esquerdo', 'canto superior direito', 'canto inferior esquerdo', 'canto inferior direito'];

const OVERLAY_DESC: Record<OverlayModo, string> = {
  padrao: 'Padrão: o launcher entra no jogo conforme as Configurações (contador de FPS ligado) ou se o jogo estiver com "Abrir este jogo sempre assim".',
  ligado: 'Ligado: o contador de FPS, o menu Shift+F1 e o upscale ficam disponíveis neste jogo, mesmo com o contador desligado nas Configurações.',
  desligado: 'Desligado: nada do launcher entra no jogo (nem contador, nem menu Shift+F1, nem upscale).',
};

/** Painel "Overlay" na tela do jogo: liga ou desliga o overlay só neste jogo e mostra o "Abrir este jogo sempre assim". */
export function OverlayJogo({ game, onToast }: { game: Game; onToast: (t: string) => void }) {
  const [st, setSt] = useState<OverlayJogoEstado | null>(null);
  // se o resultado vier nulo, mantém o estado anterior (não zera o painel)
  const atualiza = (p: Promise<OverlayJogoEstado | null>): void => { void p.then((r) => { if (r) setSt(r); }); };
  useEffect(() => {
    atualiza(api().overlayJogo(game.id));
    // a sessão termina: o menu do jogo pode ter guardado escolhas novas
    return api().onEvent((e) => { if (e.type === 'game-stopped' && e.gameId === game.id) atualiza(api().overlayJogo(game.id)); });
  }, [game.id]);
  if (!st) return null;
  const l = st.cfg.lembrar;
  return (
    <div className="niw-card">
      <div className="row" style={{ gap: 8 }}>
        <Gauge size={16} />
        <select value={st.cfg.modo} onChange={async (e) => {
          const r = await api().overlayJogoSet(game.id, { modo: e.target.value as OverlayModo });
          if (r) setSt(r);
          onToast('Vale na próxima vez que o jogo abrir');
        }}>
          <option value="padrao">Overlay: padrão</option>
          <option value="ligado">Overlay: ligado</option>
          <option value="desligado">Overlay: desligado</option>
        </select>
      </div>
      <div className="muted small">{OVERLAY_DESC[st.cfg.modo]}</div>
      {st.motivo && <div className="muted small">{st.motivo}</div>}
      {l && (
        <div className="niw-ultima">
          <div className="small muted">Abre sempre com (escolhido no menu Shift+F1 do jogo):</div>
          <Item ok={l.fps} txt={l.fps ? `Contador de FPS ligado (${CANTO_TXT[l.pos]})` : 'Contador de FPS desligado'} />
          <Item ok={l.escala} txt={l.escala ? `Upscale ligado (${l.fator ? 'Desempenho' : 'Qualidade'})` : 'Upscale desligado'} />
          {l.escala && <Item ok={l.quadros} txt={l.quadros ? 'Geração de quadros ligada' : 'Geração de quadros desligada'} />}
          <div className="row" style={{ marginTop: 6 }}>
            <button onClick={async () => { const r = await api().overlayJogoSet(game.id, { esquecer: true }); if (r) setSt(r); onToast('O jogo volta a abrir com o padrão'); }}>Esquecer</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Item({ ok, txt }: { ok: boolean; txt: string }) {
  return <div className={`niw-item ${ok ? 'ok' : ''}`}>{ok ? <CheckCircle2 size={13} /> : <CircleSlash size={13} />}<span>{txt}</span></div>;
}

/** Seção "Controle — Niw Input" nas Configurações, com teste ao vivo. */
export function NiwInputConfig({ onToast }: { onToast: (t: string) => void }) {
  const [padrao, setPadrao] = useState<NiwInputPadrao>('repacks');
  const [semOverlay, setSemOverlay] = useState(false);
  const [testando, setTestando] = useState(false);
  const [l, setL] = useState<NiwInputLeitura | null>(null);
  useEffect(() => { void api().niwInputPadrao().then(setPadrao); void api().niwInputSemOverlay().then(setSemOverlay); }, []);
  useEffect(() => {
    if (!testando) return;
    const off = api().onEvent((e) => { if (e.type === 'niwinput-teste' && e.leitura) setL(e.leitura); });
    void api().niwInputTeste('iniciar').then((r) => { if (!r.ok) { onToast(r.message ?? 'Não consegui testar'); setTestando(false); } });
    return () => { off(); void api().niwInputTeste('parar'); };
  }, [testando, onToast]);
  const pad = l?.posicoes.find((p) => p) ?? null;
  return (
    <section>
      <h2>Controle — Niw Input</h2>
      <p className="muted small">
        O controle do próprio launcher, como o Steam Input, mas sem depender da Steam. Ao abrir um jogo, o launcher entra no processo dele
        (sem alterar arquivos do jogo) e entrega o DualSense, DualSense Edge ou DualShock 4 (USB ou Bluetooth) como um controle de Xbox,
        com vibração. Desvia a API nova de controles do Windows para a XInput, esconde o controle original para não duplicar.
        Se o jogo já tiver suporte nativo ao controle PlayStation, o Niw Input não se mete.
      </p>
      <div className="row">
        <span>Ligado por padrão:</span>
        <select value={padrao} onChange={async (e) => setPadrao(await api().niwInputSetPadrao(e.target.value as NiwInputPadrao))}>
          {(Object.keys(PADRAO_TXT) as NiwInputPadrao[]).map((k) => <option key={k} value={k}>{PADRAO_TXT[k]}</option>)}
        </select>
      </div>
      <p className="muted small">Cada jogo também tem a opção própria na tela dele (Controle).</p>
      <label className="check">
        <input type="checkbox" checked={semOverlay} onChange={async (e) => setSemOverlay(await api().niwInputSemOverlay(e.target.checked))} />
        Manter a camada da Steam fora dos jogos (o Steam Input não mexe no controle; o overlay Shift+Tab e os convites por ele deixam de funcionar nos repacks online)
      </label>
      <div className="row">
        <button className={testando ? '' : 'primary'} onClick={() => { setL(null); setTestando((v) => !v); }}>{testando ? 'Parar o teste' : 'Testar controle'}</button>
        {testando && <button onClick={() => void api().niwInputTeste('vibrar')}><Vibrate size={15} />Vibrar</button>}
      </div>
      {testando && (
        <div className="niw-teste">
          {!l && <div className="muted">Procurando controles…</div>}
          {l && (
            <>
              <div className="small">Controles PlayStation lidos pelo Niw Input: <b>{l.ps}</b> · controles de Xbox: <b>{l.xbox}</b> · como o jogo vê: <b>{l.posicoes.filter(Boolean).length}</b> controle(s)</div>
              {!pad && <div className="warn small">Nenhum controle. Conecte o controle (USB ou Bluetooth) e ligue-o.</div>}
              {pad && <ControleDesenho p={pad} />}
              {pad && <div className="muted small">Aperte os botões e mexa os analógicos: tudo o que acender aqui é o que o jogo recebe.</div>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function ControleDesenho({ p }: { p: NonNullable<NiwInputLeitura['posicoes'][number]> }) {
  const b = (m: number) => (p.b & m) !== 0;
  const stick = (x: number, y: number, on: boolean) => (
    <div className={`niw-stick ${on ? 'on' : ''}`}><div className="dot" style={{ left: `${50 + (x / 32768) * 40}%`, top: `${50 - (y / 32768) * 40}%` }} /></div>
  );
  const btn = (m: number, t: string, cls = '') => <span className={`niw-btn ${cls} ${b(m) ? 'on' : ''}`}>{t}</span>;
  return (
    <div className="niw-pad">
      <div className="niw-pad-top">
        <div className="niw-trig"><div style={{ height: `${(p.lt / 255) * 100}%` }} /><span>L2</span></div>
        {btn(0x0100, 'L1')}
        <span className="grow" />
        {btn(0x0020, 'Create')}{btn(0x0400, 'PS')}{btn(0x0010, 'Options')}
        <span className="grow" />
        {btn(0x0200, 'R1')}
        <div className="niw-trig"><div style={{ height: `${(p.rt / 255) * 100}%` }} /><span>R2</span></div>
      </div>
      <div className="niw-pad-mid">
        <div className="niw-cross">
          {btn(0x0001, '▲', 'up')}{btn(0x0004, '◀', 'left')}{btn(0x0008, '▶', 'right')}{btn(0x0002, '▼', 'down')}
        </div>
        {stick(p.lx, p.ly, b(0x0040))}
        {stick(p.rx, p.ry, b(0x0080))}
        <div className="niw-cross face">
          {btn(0x8000, '△', 'up')}{btn(0x4000, '□', 'left')}{btn(0x2000, '○', 'right')}{btn(0x1000, '✕', 'down')}
        </div>
      </div>
    </div>
  );
}

const POS_TXT = ['Canto superior esquerdo', 'Canto superior direito', 'Canto inferior esquerdo', 'Canto inferior direito'];

/** Seção "Overlay nos jogos" nas Configurações: contador de FPS desenhado dentro do jogo. */
export function OverlayConfigUi() {
  const [c, setC] = useState<OverlayConfig | null>(null);
  useEffect(() => { void api().overlayConfig().then(setC); }, []);
  if (!c) return null;
  const muda = async (v: Partial<OverlayConfig>) => setC(await api().overlayConfig(v));
  return (
    <section>
      <h2>Overlay nos jogos — contador de FPS e menu</h2>
      <p className="muted small">
        O launcher desenha o FPS dentro do próprio jogo, então aparece também em tela cheia exclusiva. <b>Shift+F1</b> abre o menu dentro do jogo (mouse, setas ou controle): tempo da sessão, horas totais, relógio, FPS e o canto dele, backup do save na hora e o <b>upscale com IA</b>: o launcher deixa o jogo em janela numa resolução menor e mostra a imagem aumentada pela IA da placa NVIDIA (ou por um aumento comum nas outras placas), em tela cheia. Esc fecha. Durante o jogo, <b>Shift+F2</b> mostra
        ou esconde o contador. Cada jogo tem a própria opção de overlay na tela dele (padrão, ligado ou desligado), e o menu Shift+F1 tem "Abrir este jogo sempre assim": o jogo guarda o contador, o canto e o upscale que você escolheu e já abre assim nas próximas vezes. Funciona em janela, sem borda (borderless) e tela cheia, em DirectX 9, 10, 11, 12, OpenGL e Vulkan.
        Vale para os jogos da biblioteca abertos pelo launcher e também pela Steam ou por atalho: com o launcher aberto (pode estar na
        bandeja), ele entra no jogo alguns segundos depois que o jogo abre, como o RivaTuner. Por segurança ficam de fora jogos com
        anti-cheat (Easy Anti-Cheat, BattlEye…) e jogos da Steam com VAC (ex.: Counter-Strike 2), onde uma DLL de fora pode dar banimento. Para jogos Vulkan abertos pela Steam, o launcher registra a camada do Vulkan no Windows (como o RivaTuner e o OBS); desligar o contador tira o registro.
      </p>
      <label className="check">
        <input type="checkbox" checked={c.fps} onChange={(e) => void muda({ fps: e.target.checked })} />
        Mostrar o FPS ao abrir os jogos
      </label>
      <div className="row">
        <span>Posição:</span>
        <select value={c.pos} onChange={(e) => void muda({ pos: Number(e.target.value) as OverlayConfig['pos'] })}>
          {POS_TXT.map((t, i) => <option key={i} value={i}>{t}</option>)}
        </select>
      </div>
      <p className="muted small">Desligado, o Shift+F2 continua funcionando nos jogos em que o Niw Input (controle) está ligado.</p>
    </section>
  );
}
