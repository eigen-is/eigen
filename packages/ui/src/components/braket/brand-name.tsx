// What a wordmark such as "eigen|mail⟩" starts with: "eigen", or the name, the logo or both that the server's owner set
// on Admin's Appearance page. Those come from the server's stylesheet, which fills the logo and replaces the word, so
// they are there from the first paint. It is as high as the text around it, so the top bar, the login card and Space's
// home each give it their own size.

export function BrandName() {
    return (
        <span className="eigen-brand">
            <span className="eigen-brand-logo" />
            <span className="eigen-brand-word">eigen</span>
        </span>
    );
}
