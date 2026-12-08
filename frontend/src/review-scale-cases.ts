type Label = readonly [id: string, line: number];
type Pair = readonly [caseName: string, defect: string, control: string, label: Label];

function python(n: number): Pair[] {
  const key = n % 2 ? 'True' : 'False';
  const value = n % 2;
  return [
    ['boolean and integer keys', `record = {${key}: ${n}, ${value}: -${n}}`, `record = {${key}: ${n}, ${2 + value}: -${n}}`, ['PY014', 1]],
    ['integral float dictionary keys', `record = {${n}.0: "initial", ${n}: "final"}`, `record = {${n}.5: "initial", ${n}: "final"}`, ['PY014', 1]],
    ['computed remainder divisor', `def groups(total):\n    return total // (${n*2} % ${n})`, `def groups(total):\n    return total // (${n*2+1} % ${n})`, ['PY011', 2]],
    ['integer floor divisor', `def groups(total):\n    return total / (${n} // ${n+1})`, `def groups(total):\n    return total / (${n+1} // ${n})`, ['PY011', 2]],
    ['escape-equivalent keys', `record = {"\\u0061-${n}": 1, "a-${n}": 2}`, `record = {r"\\u0061-${n}": 1, "a-${n}": 2}`, ['PY014', 1]],
    ['unicode escapes in sequence bounds', `char = "\\U0001F680${n}"[99]`, `char = "\\U0001F680${n}"[0]`, ['PY012', 1]],
    ['value compared by identity', `def selected(key):\n    return key ${n%2 ? 'is' : 'is not'} "${n}-ticket"`, `def selected(key):\n    return key ${n%2 ? '==' : '!='} "${n}-ticket"`, ['PY015', 2]],
    ['literal argument identity versus a guard', `def selected(count):\n    return (${n}) is count`, `def selected(count):\n    return count is None or count == ${n}`, ['PY015', 2]],
    ['duplicate keys in multiline literals', `payload = {\n    "${n}": [1],\n    "${n}": [2],\n}`, `payload = {\n    "${n}": [1],\n    b"${n}": [2],\n}`, ['PY014', 3]],
    ['indexing literal with zero-based computed offset', `result = (${n}, -${n})[3 - 1]`, `result = (${n}, -${n})[3 - 2]`, ['PY012', 1]],
  ];
}

function cpp(n: number): Pair[] {
  const integer = ['int', 'long', 'long long'][n % 3];
  return [
    ['remainder-derived integer divisor', `${integer} count(${integer} x){ return x / (${2*n} % ${n}); }`, `${integer} count(${integer} x){ return x / (${2*n+1} % ${n}); }`, ['CPP003', 1]],
    ['quotient-derived zero divisor', `int count(int val){ return val % (${n} / ${n+1}); }`, `int count(int val){ return val % (${n+1} / ${n}); }`, ['CPP003', 1]],
    ['dynamic non-array vs array owner', `auto data(){ return std::make_unique<int[]>(${n} / 0); }`, `auto data(){ return std::make_unique<int[]>(${n} / 1); }`, ['CPP003', 1]],
    ['division in allocation size', `auto bad(){ return std::make_shared<int[]>(${n} % 0LL); }`, `auto bad(){ return std::make_shared<int[]>(${n} % 2LL); }`, ['CPP003', 1]],
    ['invalid constant std::array at', `int take(){ return std::array<int, 1>{${n}}.at(1); }`, `int take(){ return std::array<int, 1>{${n}}.at(0); }`, ['CPP007', 1]],
    ['mismatched smart array owner', `void buffers(){ std::unique_ptr<long> batch{new long[${n}]}; }`, `void buffers(){ std::unique_ptr<long[]> batch{new long[${n}]}; }`, ['CPP006', 1]],
    ['natural unsigned loop bound', `void scan(){ for (unsigned long slot=${n}; slot>=0; slot-=1) show(slot); }`, `void scan(){ for (unsigned long slot=${n}; slot>0; slot-=1) show(slot); }`, ['CPP004', 1]],
    ['guarded terminal lookup', `void scan(std::vector<long>& v){ for(int p=0; p<=v.size(); ++p) show(v.at(p), ${n}); }`, `void scan(std::vector<long>& v){ for(int p=0; p<=v.size(); ++p) { if (p==v.size()) break; show(v.at(p), ${n}); } }`, ['CPP001', 1]],
    ['integer constant unary bitwise not', `int page(int count){ return count / (~(-1) * ${n}); }`, `int page(int count){ return count / (~0 * ${n}); }`, ['CPP003', 1]],
    ['integer versus floating operands', `int scale(int x) { return (x + ${n}) / 0; }`, `double scale(double x) { return (x + ${n}) / 0; }`, ['CPP003', 1]],
  ];
}

function java(n: number): Pair[] {
  return [
    ['integer remainder feeds a division', `class Count { int size(int x) { return x / (${n*2} % ${n}); } }`, `class Count { int size(int x) { return x / (${n*2+1} % ${n}); } }`, ['JAVA005', 1]],
    ['integer quotient feeds a remainder', `class Count { long size(long x) { return x % (${n} / ${n+1}); } }`, `class Count { long size(long x) { return x % (${n+1} / ${n}); } }`, ['JAVA005', 1]],
    ['new fixed-size array with low index', `class Count { int first() { return new int[${n}][-1]; } }`, `class Count { int first() { return new int[${n}][0].length; } }`, ['JAVA008', 1]],
    ['new array with negative first dimension', `class Count { byte[][] make() { return new byte[-${n}][1]; } }`, `class Count { byte[][] make() { return new byte[${n}][1]; } }`, ['JAVA008', 1]],
    ['negative second dimension', `class Count { char[][] make() { return new char[2][1-${n}]; } }`, `class Count { char[][] make() { return new char[2][${n}-1]; } }`, ['JAVA008', 1]],
    ['interned string literal concatenation', `class Name { boolean test(String text) { return text == "item-${n}"; } }`, `class Name { boolean test() { return ("item-" + "${n}") == "item-${n}"; } }`, ['JAVA001', 1]],
    ['fresh object array identity', `class Name { boolean test(String[] names) { return names == new String[${n}]; } }`, `class Name { boolean test(String[] names) { return names == null || names.length == ${n}; } }`, ['JAVA007', 1]],
    ['primitive new array constant boundary', `class Count { int at() { return (new int[${n}])[0x${n.toString(16)}]; } }`, `class Count { int at() { return (new int[${n}])[0x${(n-1).toString(16)}]; } }`, ['JAVA006', 1]],
    ['self-assignment of boolean branch', `class Name { void test(boolean track) { if (track = false) System.out.println(${n}); } }`, `class Name { void test(boolean track) { if (!track) System.out.println(${n}); } }`, ['JAVA004', 1]],
    ['bitwise complement supplies a zero divisor', `class Count { int bucket(int total) { return total % (~(-1)*${n}); } }`, `class Count { int bucket(int total) { return total % (~0*${n}); } }`, ['JAVA005', 1]],
  ];
}

function javascript(n: number): Pair[] {
  return [
    ['duplicate data keys', `const item = {\n  label: ${n},\n  "label": ${n+1}\n};`, `const item = {label: ${n}, value: ${n+1}};`, ['JS010', 3]],
    ['duplicate numeric key spellings', `const item = {${n}: "a", 0x${n.toString(16)}: "b"};`, `const item = {${n}: "a", 0x${(n+1).toString(16)}: "b"};`, ['JS010', 1]],
    ['duplicate keys vs legitimate accessors', `const item = {\n  get total() { return ${n}; },\n  get total() { return ${n+1}; }\n};`, `const item = {get total() { return ${n}; }, set total(v) { save(v); }};`, ['JS010', 3]],
    ['NaN case in switch is unreachable', `function labels(x) {\n  switch(x) { case NaN: return ${n}; default: return 0; }\n}`, `function labels(x) {\n  switch(x) { case ${n}: return ${n}; default: return 0; }\n}`, ['JS011', 2]],
    ['shadowed NaN case refers to local value', `function labels(x) {\n  switch(x) { case Number.NaN: return ${n}; }\n}`, `function labels(x) {\n  const NaN = ${n};\n  switch(x) { case NaN: return ${n}; }\n}`, ['JS011', 2]],
    ['empty return before object-looking block', `function get(){\n  return\n  { data: ${n} };\n}`, `function get(){\n  return { data: ${n} };\n}`, ['JS004', 2]],
    ['typeof versus nullish sentinel', `function get(){ return typeof value === (void ${n}); }`, `function get(){ return ${n}>0 && typeof value === "undefined"; }`, ['JS007', 1]],
    ['optional chain ends before access', `function get(doc){ return (doc?.pages)[${n}]; }`, `function get(doc){ return (doc?.pages)?.[${n}]; }`, ['JS009', 1]],
    ['fresh closure identity vs invocation', `function get(make){ return (function(){return ${n};}) === make; }`, `function get(make){ return make() === ${n}; }`, ['JS005', 1]],
    ['chained relational comparison', `function inBand(x){ return ${n} <= x < ${n+1}; }`, `function inBand(x){ return ${n} <= x && x < ${n+1}; }`, ['JS008', 1]],
  ];
}

export const scaleGenerators = {python, cpp, java, javascript};
