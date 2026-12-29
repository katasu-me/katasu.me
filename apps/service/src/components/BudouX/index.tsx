import { jaModel, Parser } from "budoux";

type Props = {
  children: string;
};

export default function BudouX({ children }: Props) {
  const parser = new Parser(jaModel);
  let offset = 0;

  const result = parser.parse(children).map((word) => {
    offset += word.length;

    return (
      <span className="inline-block" key={`${offset}-${word}`}>
        {word}
      </span>
    );
  });

  return <>{result}</>;
}
