MAB Humidor MVP PWA

Arquivos prontos para publicar no GitHub Pages. Faça upload do CONTEUDO desta pasta para a raiz do repositorio.

Versao 1.0.1:
- Corrigido zoom automatico nos campos no iPhone.
- Seletor de foto permite Fototeca ou Camera no iOS.


Versao 1.0.2:
- Reforco do bloqueio de zoom ao focar campos no Safari/iOS.
- Campos mantidos em 16px no WebKit e viewport travado em escala 1.
- Mantida selecao de imagem via Fototeca, Camera ou Arquivos do iPhone.
- Cache PWA atualizado para v1.0.2.


Versao 1.0.3:
- Formulario de cadastro passa a uma coluna no iPhone/mobile.
- Campos usam 17px para evitar autozoom do Safari iOS.
- Removido workaround JavaScript de foco da v1.0.2.
- Dialog e formulario limitados a largura real da viewport, sem overflow horizontal.
- Mantida escolha de imagem pela Fototeca, Camera ou Arquivos do iPhone.
- Cache PWA atualizado para v1.0.3.


Versao 1.0.4:
- Correcao estrutural de atualizacao da PWA no Safari.
- Navegacao em network-first.
- Service Worker com skipWaiting e clients.claim.
- Exclusao automatica de caches de versoes antigas.
- CSS, JS e manifest com URLs versionadas para evitar reutilizacao do cache anterior.
- Formulario mobile de uma coluna mantido.


Versao 1.1.0: abas Resumo/Charutos/Mais; status Em transito/Disponivel/Esgotado; recebimento; composicao com Miolo; harmonizacao alcoolica e nao alcoolica; edicao completa; Safe Area do cadastro; cache PWA versionado.

Versao 1.1.1: hotfix do botao Novo charuto, reposicionado acima da navegacao inferior e da Safe Area do iPhone.

Versao 1.2.0: novo icone premium; Safe Area na ficha de detalhes; tempo medio de fumada; cadastro estruturado de lojas/fornecedores; associacao editavel aos charutos existentes; fornecedores incluidos no backup.

Versao 1.2.1: aba Lojas dedicada; migracao automatica do campo Loja dos charutos antigos; deduplicacao por nome; ligacao automatica charuto-fornecedor; fornecedores importados entram como A definir; indicadores por fornecedor.

Versao 1.3.0: fluxo Fumei um com avaliacao/comentarios/tempo/sabores; historico de degustacoes; registro retroativo; financeiro com investimento acumulado, valor consumido e saldo; historico de compras por lote; nova compra; custo FIFO; icone externo com novos nomes fisicos para iOS.

Versao 1.3.1: avaliacao guiada no registro de fumada, com significados de 1 Ruim a 5 Excelente e suporte a meios pontos.

Versao 1.6.0: aba Fumei na barra inferior com listagem de todas as fumadas ordenadas da mais recente para a mais antiga; exibicao das caracteristicas cadastradas do charuto (foto, nome, origem, forca, vitola e composicao) e dados da fumada (data, nota, tempo real, sabores e comentarios); total de fumadas e busca por nome; edicao de qualquer campo da fumada pelo dialogo #smokeDlg sem alterar estoque, custo ou retroactive; recalculo automatico de nota e tempo medio; atalho para edicao dos dados do charuto; geracao automatica de IDs para fumadas legadas; navegacao inferior ajustada para 5 abas.

Versao 2.0.0:
- Estoque calculado por lote: compras a caminho nao bloqueiam mais o que ja esta em casa.
- Compras e fumadas podem ser corrigidas e excluidas; acerto de contagem com motivo; desfazer.
- Datas no fuso do aparelho; notas convertidas ao trocar a escala; limite para Bom passa a valer.
- Importacao de backup em transacao unica; fotos novas reduzidas; copia de seguranca dos dados antes da migracao.
- Cronometro da fumada, avaliacao por estrelas, sabores por botoes, cadastro curto, arquivar, duplicar, lista de desejos.
- Indicadores de ritmo, gosto, dinheiro e colecao; sugestao do dia, recompra e esquecidos; umidade e temperatura.
- Visual no padrao iOS com modo claro e escuro; navegacao em 4 abas (Inicio, Humidor, Diario, Ajustes).

Versao 2.0.1: card Desde o inicio fecha a conta e mostra os charutos fora das compras registradas.

Versao 2.0.2: botao para registrar como comprados os charutos fora das compras, sem mudar o estoque.
