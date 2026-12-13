# ZPI documentation

HomeSplit project documentation in LaTeX, based on the [ZPI documentation template](https://wit.pwr.edu.pl/d/oGBUKOTtQKxVvAU1oREFBPF0WUXJ-VFtOSylDC0QHFm9PFQk5Eht1FRMSWHoFPFgHFkhCfn5aXlJfOA/zpi_szablon_dokumentacji-1.docx).

| File | Contents |
| --- | --- |
| `main.tex` | title page data and the list of sections |
| `zpi.sty` | formatting that follows the template |
| `sections/` | sections 1–9 and the appendices (`10-appendices.tex`) |
| `references.bib` | bibliography |
| `figures/` | figures |
| `figures/bpmn/` | BPMN diagrams: `.bpmn` sources and their PDF exports |
| `figures/uml/` | UML diagrams in TikZ: the domain model (`domain-model.tex`, included with `\input`) and the class diagram (`class-diagram.tex`, a standalone A3 page compiled to `class-diagram.pdf` for appendix A) |
| `figures/db/` | Database diagram in UML (`erd.pdf`, A3, appendix B) generated from PostgreSQL by `erd.py`; shared catalog query, model and line router in `erd_core.py`, layout in `erd_layout.py`, catalog snapshot in `schema.json` |
| `figures/screens/` | App screenshots for section 9, with callouts added by `\zrzut` and `\odn` |

## Building

Building requires LuaLaTeX and Biber, for example from the MacTeX distribution (`brew install --cask mactex-no-gui`).

```bash
cd docs/documentation && latexmk
```

`latexmk -c` removes the auxiliary files.

In VS Code or Cursor, the LaTeX Workshop extension rebuilds the PDF on every save. On Overleaf, set *Menu → Compiler → LuaLaTeX*.

## Database diagram

`figures/db/erd.pdf` is generated from the PostgreSQL catalog (tables, columns, keys) by `figures/db/erd.py`, which writes the TikZ source `erd.tex` and compiles it with LuaLaTeX. It uses plain UML: tables are «table» classes, cascading foreign keys are compositions and the other foreign keys associations; the lines to `organization`, `user` and `household_membership_history` share trunks. The catalog query, model and line router are in `figures/db/erd_core.py`. Class positions, trunks and routing hints are set by hand in `figures/db/erd_layout.py`; the lines are routed automatically. Requirements: Python 3.10+, LuaLaTeX with `fontspec` and the TeX Gyre Termes font (both in MacTeX); Ghostscript only for `--png`. A run against the database also refreshes `schema.json`. The build fails if the drawing enters the areas where the report prints the appendix title and page number.

```bash
# from the repository root, with the postgres service from compose.yaml running
python3 docs/documentation/figures/db/erd.py
# without a database, from the snapshot figures/db/schema.json
python3 docs/documentation/figures/db/erd.py --offline
# another database
PSQL="psql -h localhost -U postgres -d homesplit" python3 docs/documentation/figures/db/erd.py
```

The build runs in `/tmp/erd-build` (`--build` changes it); `--png 100` also renders `erd-preview.png` there.

## Appendices

Appendices A and B are single A3 landscape pages, inserted by `\zpizalacznik` from `zpi.sty`, which prints the title at the top left and the page number at the bottom. Their PDFs are committed and must be rebuilt after a change:

```bash
cd docs/documentation
# class diagram (appendix A)
lualatex -output-directory=/tmp/cls-build figures/uml/class-diagram.tex && cp /tmp/cls-build/class-diagram.pdf figures/uml/
# database diagram (appendix B), see above
python3 figures/db/erd.py --offline
```

## Common commands

| Purpose | Command |
| --- | --- |
| Cite a source from `references.bib` | `\cite{key}` |
| Insert a figure from `figures/` | `\includegraphics{name}` |
| Label a figure or table | `\label{fig:name}` |
| Reference a label in the text | `\ref{fig:name}` |
