// GitHub Actions 用的 node:test reporter：失敗的測試輸出成 ::error 註記，
// 在 Actions 的摘要頁（和不需登入的 check-run annotations API）就能看到失敗原因。
const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

export default async function* githubAnnotations(source) {
    for await (const event of source) {
        if (event.type !== 'test:fail') continue;
        const { name, file, line, details } = event.data;
        const err = details?.error;
        // 檔案層級的失敗會連同其中每個測試再報一次，只留最內層的
        if (err?.failureType === 'subtestsFailed') continue;
        const cause = err?.cause ?? err;
        const message = cause?.message ?? String(cause);
        const props = [
            file && `file=${escProp(file.replace(process.cwd() + '/', ''))}`,
            line && `line=${line}`,
            `title=${escProp(name)}`
        ].filter(Boolean).join(',');
        yield `::error ${props}::${esc(message)}\n`;
    }
}
