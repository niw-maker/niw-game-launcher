import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { confereEspaco, espacoLivre } from '../src/main/store/espaco';

const GB = 1024 ** 3;

describe('espaço em disco antes de baixar', () => {
  it('bloqueia quando o download não cabe e avisa quando a instalação pode não caber', () => {
    expect(confereEspaco(50 * GB, 20 * GB)).toMatchObject({ ok: false });
    expect(confereEspaco(50 * GB, 20 * GB).aviso).toContain('50,0 GB');
    expect(confereEspaco(10 * GB, 20 * GB)).toMatchObject({ ok: true });
    expect(confereEspaco(10 * GB, 20 * GB).aviso).toContain('2 a 3 vezes');
    expect(confereEspaco(10 * GB, 100 * GB)).toEqual({ ok: true });
  });

  it('sem tamanho conhecido ou sem saber o espaço: deixa baixar', () => {
    expect(confereEspaco(null, 1)).toEqual({ ok: true });
    expect(confereEspaco(10 * GB, null)).toEqual({ ok: true });
  });

  it('lê o espaço livre do disco', () => {
    expect(espacoLivre(tmpdir())).toBeGreaterThan(0);
  });
});
