import { createRoot } from "react-dom/client";
import { Editor } from "./ui/Editor";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("找不到根节点");
createRoot(root).render(<Editor />);
