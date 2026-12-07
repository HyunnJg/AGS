export function PartialReplyStatus() {
  return (
    <details className="partial-reply">
      <summary>부분 답변</summary>
      <p>모델이 출력 한도에 도달했습니다. 그때까지 받은 내용은 대화에 저장되어 다시 열 수 있습니다.</p>
    </details>
  );
}
