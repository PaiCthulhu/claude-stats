// Só a carga mais recente desenha. begin() devolve uma função que diz se aquela carga ainda é a última:
// trocar de conta rápido (A → B) não deixa a resposta atrasada de A por cima de B.
export function createLatest() {
  let n = 0;
  return {
    begin() {
      const mine = ++n;
      return () => mine === n;
    },
  };
}
