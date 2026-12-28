# Datalume

**Do dado bruto à conclusão, com cada decisão explicada.**

O Datalume é um analisador de dados que roda no navegador. Você envia um CSV de qualquer área, e ele:

1. **Entende** a base: detecta separador, codificação, cabeçalho e o tipo de cada coluna (número, data, categoria, código, texto livre, sim/não). Nenhuma coluna é obrigatória.
2. **Diagnostica** a qualidade em quatro dimensões (completude, validade, unicidade e consistência) e descobre relações entre colunas: fórmulas `A × B = C`, códigos que determinam descrições e colunas identificadoras.
3. **Trata** os problemas com 13 regras documentadas. Só corrige quando há evidência, sinaliza o que depende de validação e mostra exemplos de antes e depois.
4. **Explica** o que os dados mostram: tendência, meses atípicos, concentração (curva ABC), segmentos destoantes, correlações e distribuições, cada descoberta com "por que importa" e "próximo passo".
5. **Conclui** com um relatório executivo pronto para imprimir, salvar em PDF ou baixar em HTML.

O arquivo **não sai do navegador**. O processamento acontece em um Web Worker, lendo o arquivo em blocos (testado com 1 milhão de linhas, cerca de 120 MB).

## Estrutura
```
index.html                   páginas e textos
styles.css                   visual (tema claro e escuro, responsivo, impressão)
app.js                       interface: navegação, etapas, relatório e dados de exemplo
charts.js                    gráficos responsivos (reconstruídos conforme a largura da tela)
engine.js                    motor: leitura, inferência de tipos, diagnóstico, tratamento e descobertas
worker.js                    executa o motor em segundo plano
ai.js                        camada de IA opcional (narrativa a partir do resumo)
lib/plotly.min.js            biblioteca de gráficos (local, sem CDN)
netlify/functions/insights.mjs   função de servidor opcional para a IA
netlify.toml                 configuração do Netlify
```

## Testar localmente
O navegador bloqueia o processamento em segundo plano em páginas abertas direto do disco. Na pasta do projeto:
```
python -m http.server 8000
```
Acesse https://datalume-kauan.netlify.app/ e clique em **Usar dados de exemplo** ou envie seu CSV.

## Publicar
- **Netlify:** conecte o repositório ou arraste a pasta em app.netlify.com/drop. O `netlify.toml` já está configurado.
- **GitHub Pages:** Settings > Pages > Deploy from a branch > `main` / root. O arquivo `.nojekyll` já está incluído.

## IA (opcional)
A análise não depende de IA. A IA só redige uma narrativa executiva e recebe **apenas o resumo estatístico** (nomes de colunas, indicadores e descobertas), nunca as linhas do arquivo.

- **Modo servidor (Netlify):** defina as variáveis de ambiente `AI_API_KEY`, `AI_MODEL` e, se precisar, `AI_BASE_URL` (padrão `https://api.openai.com/v1`; qualquer API compatível com `/chat/completions` funciona). A chave fica no servidor.
- **Modo "minha chave":** o usuário informa URL, modelo e chave na tela. A chave fica só na memória da aba. No GitHub Pages, que não roda funções de servidor, este é o único modo disponível.

## Regras de tratamento
| Regra | Classe | O que faz |
|---|---|---|
| E1 | Estrutura | Ajusta linhas com número de campos diferente do cabeçalho |
| P1 | Padronização | Remove espaços extras |
| P2 | Padronização | Converte NULL, N/A, "-" etc. em vazio real |
| P3 | Padronização | Unifica grafias do mesmo valor pela forma mais frequente |
| V1 | Validade | Troca por vazio os valores incompatíveis com o tipo da coluna (o registro é mantido) |
| V2 | Validade | Sinaliza datas implausíveis |
| C1 | Correção | Corrige a descrição pelo código predominante (só quando ele representa 80% ou mais dos casos) |
| C2 | Correção | Calcula valores ausentes por relação aritmética detectada |
| I1 | Investigação | Sinaliza registros em que a conta A × B = C não fecha |
| I2 | Investigação | Sinaliza valores extremos (fora de Q1 − k·IQR e Q3 + k·IQR) |
| I3 | Investigação | Sinaliza negativos raros em colunas quase sempre positivas |
| U1 | Unicidade | Sinaliza ou remove linhas duplicadas |
| U2 | Unicidade | Sinaliza identificadores repetidos |

## Limitações
- Lê CSV, TSV e TXT. Planilhas do Excel precisam ser salvas como CSV.
- Os tipos e as relações são inferidos e podem errar em bases muito heterogêneas: confira a Visão geral.
- Correlação não indica causa. As interpretações dependem do contexto do negócio.
