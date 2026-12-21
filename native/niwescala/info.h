// Canal do Niw Escala para o overlay do jogo: bloco de memória nomeado "Local\NiwEscalaInfo-<pid do jogo>".
// O niwescala.exe escreve a cada ~0,5 s; o overlay (niwinput.dll / niwvk.dll) só lê. C puro; quem inclui já tem windows.h.
#pragma once
#define NIW_INFO_VERSAO 1
// motivo (quando a geração de quadros foi pedida e não está gerando)
#define NIW_MOTIVO_OK 0        // gerando, ou geração não pedida
#define NIW_MOTIVO_RAPIDO 1    // jogo rápido demais: o dobro não cabe no monitor
#define NIW_MOTIVO_PESADA 2    // placa lenta (acima de 8 ms por quadro criado)
#define NIW_MOTIVO_MEDINDO 3   // jogo parado/lento ou ainda medindo
#define NIW_MOTIVO_INDISP 4    // geração indisponível (falhou ao preparar)
typedef struct NiwEscalaInfo {
    LONG versao;       // NIW_INFO_VERSAO
    LONG seq;          // sobe a cada escrita (o leitor vê que o niwescala está vivo)
    float fpsJogo;     // quadros reais do jogo por segundo
    float fpsTela;     // quadros mostrados na tela por segundo
    float fpsCriados;  // quadros criados por segundo
    LONG gerando;      // 1 = geração ativa, mostrando quadros criados agora
    LONG motivo;       // NIW_MOTIVO_*
    float hzMonitor;   // taxa do monitor da saída
    float msGer;       // ms na placa por quadro criado (0 = sem medida)
} NiwEscalaInfo;
