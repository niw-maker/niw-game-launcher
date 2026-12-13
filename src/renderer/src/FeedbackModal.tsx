// Janela de feedback: erro/bug ou sugestão, enviado como relato no GitHub do projeto.
import { useState } from 'react';
import { Bug, Lightbulb, X } from 'lucide-react';
import { api } from './format';

export function FeedbackModal({ onClose, onToast }: { onClose: () => void; onToast: (t: string) => void }) {
  const [kind, setKind] = useState<'bug' | 'sugestao'>('bug');
  const [text, setText] = useState('');
  const [tech, setTech] = useState(true);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>Mandar feedback</h2>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="row" style={{ margin: '14px 0 10px' }}>
          <button className={`chip ${kind === 'bug' ? 'on' : ''}`} onClick={() => setKind('bug')}><Bug size={14} />Erro / bug</button>
          <button className={`chip ${kind === 'sugestao' ? 'on' : ''}`} onClick={() => setKind('sugestao')}><Lightbulb size={14} />Sugestão</button>
        </div>
        <textarea rows={7} autoFocus value={text} onChange={(e) => setText(e.target.value)}
          placeholder={kind === 'bug' ? 'O que aconteceu? O que você estava fazendo? (ex.: cliquei em Jogar no Onimusha e a Steam não abriu)' : 'O que você gostaria que o launcher fizesse?'}
          style={{ font: 'inherit', fontSize: 14 }} />
        <label className="check" style={{ marginTop: 10, fontSize: 13 }}>
          <input type="checkbox" checked={tech} onChange={(e) => setTech(e.target.checked)} />
          Incluir informações técnicas (versão, Windows e últimas linhas do registro de erros, com o seu nome de usuário escondido)
        </label>
        <p className="muted small">Abre no navegador um relato já preenchido no GitHub do launcher: é só clicar em "Submit new issue". O relato fica público no GitHub.</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button onClick={onClose}>Cancelar</button>
          <button className="primary" disabled={text.trim().length < 5} onClick={async () => {
            await api().sendFeedback({ kind, text, includeTech: tech });
            onToast('Relato aberto no navegador: confira e clique em "Submit new issue"');
            onClose();
          }}>Abrir relato no GitHub</button>
        </div>
      </div>
    </div>
  );
}
