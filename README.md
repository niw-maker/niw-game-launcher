# Niw Game Launcher

Launcher de jogos pessoal que junta tudo num lugar só:
- biblioteca;
- horas jogadas;
- contas Steam isoladas;
- saves na nuvem;
- loja de repacks.

Feito para uso próprio, no lugar de Playnite + Ludusavi + rclone + TcNo + Hydra.

## Estado atual (v0.6.0)

### Rodada de ajustes do Lucas (v0.6.0)
- **Visual novo:** barra lateral com ícones (lucide-react), tema escuro roxo→ciano, faixa "Continue jogando" e ícone de controle (`scripts/gerar-icone.ps1`).
- **Loja com vitrine:**
  - destaque, mais baixados da semana e em alta (catálogo do Hydra);
  - mais vendidos (Steam);
  - multiplayer e mais populares de todos os tempos (SteamSpy).
  - Clicar num jogo abre as opções das suas fontes.
- **Pasta de download = pasta da biblioteca** (escolhida entre as pastas vigiadas). Ao terminar, a biblioteca escaneia de novo.
- **Real-Debrid e TorBox:** token da conta em Configurações. Cada opção da loja ganha o botão do serviço, que baixa o torrent/link nos servidores dele; o launcher puxa os links diretos.
- **Nuvem simples:**
  - **pasta de rede** (`\\niwzinn.local\AppData\niw-launcher-saves`, detectada sozinha);
  - **Google Drive pelo rclone**: "Usar o login do Ludusavi" (copia só a seção do Drive do `%APPDATA%\rclone\rclone.conf`, sem alterar o original) ou "Entrar com o Google" (`rclone authorize drive`).
  - O rclone usado é o da pasta do launcher antigo (`meu launcher jogos\rclone`) ou um `resources/bin/rclone.exe`.
- **Steam em duas abas:**
  - "Steam principal": os 532 jogos da conta, vindos do Playnite, com Instalar (`steam://install`) e Abrir;
  - "Contas do launcher": a Steam própria com as contas compradas.
- **Zerados do Playnite:** status, categoria ou tag "zerado". Zerados e favoritos não instalados entram na biblioteca como "não instalado".
- **Playnite aberto:** os bancos ficam travados, então a importação lê o backup automático mais recente dele (`Playnite\Backup\*.zip`).
- **Correções:**
  - a janela da conta principal não fechava depois de "Confirmar";
  - o app fechava o banco enquanto tarefas ainda o usavam, ficando invisível;
  - os erros agora vão para `%APPDATA%\NiwGameLauncher\logs\main.log`.


### Torrent, atualização e atalhos (v0.5.0)
- **Torrent embutido:** aria2c oficial 1.37.0, rodando escondido e controlado por JSON-RPC em 127.0.0.1 com segredo aleatório.
  - A sessão é salva em `torrents.session`, então os torrents continuam depois de reabrir o launcher.
  - O `aria2c.exe` não vai para o git: `scripts/baixar-aria2.mjs` baixa da release oficial ao rodar `npm run dist:win`.
- **Atualização** pela API de releases do GitHub (repositório público):
  - o portátil baixa o novo `.exe` e um `.cmd` troca o arquivo depois que o launcher fecha;
  - o instalado roda o `setup.exe` com `/S --force-run`.
- **Atalhos:** o portátil pergunta na primeira abertura (área de trabalho e Menu Iniciar); também há um botão nas Configurações.


### Loja de repacks (v0.4.0)
- **Fontes no formato do Hydra** (`{ name, downloads: [{ title, uris, uploadDate, fileSize }] }`).
  - O launcher não vem com nenhuma fonte.
  - **Importar do Hydra** lê uma cópia do banco LevelDB do Hydra (`%APPDATA%hydralauncherhydra-db`) com um leitor próprio (Snappy + SSTable + log) e traz as URLs das fontes.
- As fontes ficam num índice local (SQLite), atualizado uma vez por dia. Cada fonte mostra o motivo quando falha: bloqueada na região (451), não existe mais (404), domínio não encontrado...
- **Busca** agrupada por jogo (sem versão nem "Free Download"), com capa da Steam e opções por fonte, tamanho e data.
- **Downloads feitos pelo próprio launcher** (HTTP com retomada, 2 ao mesmo tempo): pixeldrain, MediaFire (o link direto é resolvido a cada tentativa) e links diretos.
  - Magnets abrem no programa de torrent do Windows.
  - Os outros sites (1fichier, datanodes...) abrem no navegador.
- Ao terminar, descompacta .zip/.rar/.7z com o `tar.exe` do Windows.
- **Instalar:** verifica os arquivos com o Windows Defender (`MpCmdRun`) e abre o `setup.exe`. Instalando numa pasta vigiada, o jogo aparece sozinho na biblioteca.


### Saves na nuvem (v0.3.0)
- **Motor próprio**, sem Ludusavi nem rclone. O launcher só usa como dados o manifesto aberto do projeto Ludusavi, que diz onde cada jogo guarda o save. Ele é baixado e atualizado uma vez por semana.
- **Onde procura os saves:**
  - caminhos do manifesto (`<winDocuments>`, `<winAppData>`, `<base>`, registro HKCU...);
  - pastas dos emuladores de repack (Goldberg, GSE, CODEX, RUNE, EMPRESS, OnlineFix, SKIDROW...);
  - pastas adicionadas à mão na tela do jogo.
- **Backup automático depois de cada sessão**, mesmo com o jogo aberto por fora do launcher.
  - Só faz um pacote novo se o save mudou.
  - Guarda as 15 últimas versões no PC, em `%APPDATA%\NiwGameLauncher\saves`.
- **Destinos:**
  - **Servidor niwzinn** por SFTP, com a chave própria do launcher. A pasta no servidor é `~/niw-launcher-saves`.
  - **Google Drive** pela API oficial, com escopo `drive.file` (o launcher só vê o que ele mesmo criou). A pasta no Drive é `NiwGameLauncher/saves`.
  - Envio que falhar fica pendente e é tentado de novo.
- **Antes de abrir pelo launcher:** se a nuvem tiver um save mais novo, ele é trazido. O save do PC é guardado antes como cópia de segurança.
  - Se o save mudou nos dois lados, o launcher pergunta qual usar.
  - A escolha "manter o deste PC" não é perguntada de novo.
- **Histórico de versões** na tela do jogo, com "Restaurar" em cada uma.

### Contas Steam isoladas (v0.2.0)
- **Steam própria do launcher:** uma cópia do `steam.exe` em `%APPDATA%\NiwGameLauncher\steam-contas`, que baixa o resto sozinha na primeira abertura. Ela fica só com as contas extras, e a Steam principal continua só com a sua conta.
- **Adicionar conta** (tela Contas Steam): o launcher abre a Steam própria na tela de login. Você entra, marca "Lembrar de mim" e fecha a Steam.
- **Dono de cada jogo:** vem do `LastOwner` do appmanifest. Também dá para escolher a conta à mão na tela do jogo.
- **Jogar (offline):**
  1. o launcher fecha a Steam principal, se estiver aberta, e guarda os valores do registro da Steam;
  2. marca a conta no `loginusers.vdf` (`WantsOfflineMode=1`, `SkipOfflineModeWarning=1`) e no `AutoLoginUser`;
  3. roda `steam.exe -silent -applaunch <appid>` da Steam própria;
  4. quando o jogo fecha (com folga de 20 s), fecha a Steam própria, restaura o registro e reabre a Steam principal, se ela estava aberta.
- **Abrir online:** o mesmo fluxo com `WantsOfflineMode=0`, para renovar o Denuvo.
- Se o launcher cair no meio, a restauração do registro é feita na próxima abertura (`sessao-conta.json`).
- As duas Steams usam as mesmas pastas de biblioteca, então nada é baixado de novo.

### Base (v0.1.0)

- **Biblioteca com escaneamento automático:** cada subpasta de uma pasta vigiada vira um jogo. Uma pasta nova aparece sozinha em até 15 s, com aviso.
  - O executável é escolhido automaticamente: ignora desinstaladores, redistribuíveis e relatórios de erro, e dá preferência ao nome parecido com o do jogo.
  - Pastas que só têm o instalador do repack ficam de fora.
  - O nome é limpo de tags como `[DODI Repack]`, `-InsaneRamZes`, `v1.2.3`, `(2020)`.
- **Jogos da Steam** entram sozinhos pelos `appmanifest_*.acf`, já com a conta dona (`LastOwner`).
- **Metadados da loja da Steam:** capa vertical, banner, descrição, gêneros, desenvolvedora e data. Se a capa vier errada, a tela "Corrigir capa e dados" permite escolher outra.
- **Horas jogadas como na Steam:** total, últimas 2 semanas, última vez, gráfico de 30 dias e lista de sessões.
  - As horas contam **mesmo se o jogo for aberto pela Steam, por atalho ou pelo Hydra**. O launcher fica na bandeja e vigia os processos a cada 5 s.
  - Programas da Steam (Wallpaper Engine, Lossless Scaling...) não contam horas, mas isso pode ser ligado em cada jogo.
- **Favoritos e zerados** (com a data em que zerou), filtros e busca.
- **Importação só de leitura:**
  - do Playnite: horas, favoritos, capas e jogos fora da Steam;
  - das horas da Steam: de todas as contas que já entraram na Steam principal.
  - Importar de novo não soma as horas duas vezes.
- Abre junto com o Windows, minimizado na bandeja.

## Como usar

1. Baixe `NiwGameLauncher-x.y.z-setup.exe` (instalador) ou `NiwGameLauncher-x.y.z-portable.exe` na página de releases.
2. Na primeira abertura, o launcher:
   - importa o Playnite (`Documents\meu launcher jogos\Playnite`);
   - importa as horas da Steam;
   - passa a vigiar a pasta `jogoshydra`.
3. Em **Configurações**, dá para adicionar outras pastas vigiadas e repetir as importações.

Os dados ficam em `%APPDATA%\NiwGameLauncher` (`biblioteca.db` e `imagens/`).

## Desenvolvimento

```
npm install
npm run dev        # app em modo desenvolvimento
npm test           # testes (vitest)
npm run typecheck
npm run dist:win   # gera dist/*-portable.exe e *-setup.exe
```

- Electron 45 + React 19 + Vite + TypeScript. Banco `node:sqlite` (sem módulo nativo).
- `src/main`: biblioteca, Steam, vigia de processos, importações. `src/renderer`: interface. `resources/scripts`: scripts PowerShell (leitura do Playnite e vigia de processos).
- **Modo de teste:** renderiza as telas fora da tela, sem capturar a tela do usuário.
  - `NIWGL_DATA=<pasta>`: usa uma pasta de dados separada.
  - `NIWGL_SNAPSHOT=<pasta>`: salva PNGs das telas e um `relatorio.json`, depois fecha.
  - `NIWGL_SNAPSHOT_STEPS=biblioteca,filtro:Favoritos,jogo:Nome,config,esperar:ms`: passos do roteiro.
  - `NIWGL_SNAPSHOT_JS=<arquivo.js>`: roteiro executado na página antes dos passos.

## Próximas versões

