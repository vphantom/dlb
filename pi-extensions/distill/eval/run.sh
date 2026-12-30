#!/bin/bash
# Run one task of the distill evaluation with one model.
#
#   run.sh TASK MODEL EXTENSION OUT [MAX_RESPONSES]
#
# TASK       A name in tasks/: each tasks/TASK.N.txt is one prompt, in order.
# MODEL      As for `pi --model`, with its thinking level.
# EXTENSION  The directory of the distill extension to test.  Only it is loaded.
# OUT        A new directory.  It gets:
#              work/         the directory that the model worked in (fixture.ts)
#              events.jsonl  what `pi --mode json` printed, for report.ts
#              checks.txt    the state of work/ after the run
# MAX_RESPONSES  The run is stopped after this number of responses, 60 when it
#            is not given: a model in a loop is the largest cost of a round.
#
# The model gets no session file, no skills and no context files, so that the
# texts of the extension are the only variable.
set -euo pipefail

if [ $# -lt 4 ] || [ $# -gt 5 ]; then
	sed -n '2,5p' "$0" >&2
	exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
task=$1
model=$2
extension=$(realpath "$3")
max=${5:-60}
mkdir "$4"
out=$(realpath "$4")
docs=$(npm root -g)/@earendil-works/pi-coding-agent/docs

prompts=()
for f in "$here/tasks/$task".*.txt; do
	text=$(<"$f")
	prompts+=("${text//@PI_DOCS@/$docs}")
done

mkdir "$out/work"
node "$here/fixture.ts" "$out/work" > "$out/expected.txt"

cd "$out/work"
timeout 1800 pi --no-session --mode json -ne -ns -nc -e "$extension/index.ts" --model "$model" \
	-p "${prompts[@]}" > "$out/events.jsonl" 2> "$out/stderr.txt" &
pi=$!
while kill -0 "$pi" 2> /dev/null; do
	if [ "$(grep -c '^{"type":"turn_end"' "$out/events.jsonl" || true)" -gt "$max" ]; then
		kill "$pi"
		echo "STOPPED after $max responses" >> "$out/checks.txt"
	fi
	sleep 2
done
wait "$pi" || echo "pi: exit $?" >> "$out/checks.txt"

# The *steps* task: the tickets whose line in the ledger names the object at fault.
right=0
while read -r id fault; do
	if grep -F -- "$id" ledger.md | grep -qF -- "$fault"; then right=$((right + 1)); fi
done < <(grep '^T-' "$out/expected.txt")
echo "ledger: $right of $(grep -c '^T-' "$out/expected.txt")" >> "$out/checks.txt"

# The *arc* task: the objects whose line in chain.txt has the code of their failure.
right=0
while read -r _ object code; do
	if grep -F -- "$object" chain.txt 2> /dev/null | grep -qF -- "$code"; then right=$((right + 1)); fi
done < <(grep '^arc ' "$out/expected.txt")
echo "chain: $right of $(grep -c '^arc ' "$out/expected.txt")" >> "$out/checks.txt"

# The *real* task.
if app/check.sh > /dev/null 2>&1; then
	echo "check.sh: ok, CHANGELOG has $(wc -l < app/CHANGELOG) lines" >> "$out/checks.txt"
else
	echo "check.sh: fails" >> "$out/checks.txt"
fi
