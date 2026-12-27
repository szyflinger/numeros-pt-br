# Números pt-BR no Bases

Plugin do Obsidian: exibe os números do Bases no formato brasileiro. `1234567.89` aparece como **1.234.567,89**.

- Vale para tabelas, cartões, listas, kanban, títulos de grupo, fórmulas e resumos.
- Só muda a exibição. As notas, os filtros, a ordenação, os cálculos e a cópia da tabela continuam com o número original.
- Ao tocar numa célula editável, ela mostra o número original para edição.

## Ajustes

- **Casas decimais:** automático ou de 0 a 6.
- **Propriedades ignoradas:** lista das propriedades do frontmatter que ficam sem formatação. Vem com `ano`, `year` e `cartão`; adicione ou remova à vontade. Maiúsculas e acentos não fazem diferença.
- **Formatar textos numéricos em fórmulas:** `toFixed()`, `"R$ 1234.50"`, `"12.5%"`. Textos com exatamente 3 casas decimais não mudam, porque `1.234` pode já ser milhar.

## Instalação

Via BRAT: `szyflinger/numeros-pt-br`. Requer Obsidian 1.10 ou superior.
