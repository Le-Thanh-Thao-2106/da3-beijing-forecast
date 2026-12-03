from dataclasses import dataclass

import numpy as np


@dataclass
class Ensemble:
    estimators: list
    meta_model: object = None

    def predict(self, frame):
        predictions = np.column_stack([model.predict(frame) for model in self.estimators])
        if self.meta_model is not None:
            return self.meta_model.predict(predictions)
        return predictions @ np.array([0.4, 0.35, 0.25])
