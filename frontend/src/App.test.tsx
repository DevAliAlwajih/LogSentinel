import { render, screen } from "@testing-library/react";
import App from "./App";

describe("App", () => {
  it("renders the console title", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "LogSentinel" })).toBeInTheDocument();
  });
});
